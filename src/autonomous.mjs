import { randomBytes } from "node:crypto";
import { readJson, writeJsonAtomic, utcStamp } from "./files.mjs";
import { createRunLog, logWorkflowEvent } from "./runlog.mjs";
import { checkDue, epochIdFor, initSchedule, markNightDone, scheduleFile } from "./schedule.mjs";
import { runNight } from "./runner.mjs";
import { finalizeAnalysis, recordSessionState } from "./proposals.mjs";
import { join } from "node:path";

/**
 * Six-hour autonomous workflow runner.
 * 
 * Runs the scheduling tick in a loop for a configured duration (default 6 hours),
 * with a configurable interval between ticks (default 10 minutes).
 * 
 * Uses durable checkpointing to track:
 * - Start time and session ID
 * - Each tick's execution
 * - Running epoch and status
 * - Completed and failed nights
 * 
 * On restart, resumes from the last checkpoint without duplicating work.
 */

const AUTONOMOUS_DIR_NAME = "autonomous";

function autonomousStateFile(stateDir, sessionId) {
  return join(stateDir, AUTONOMOUS_DIR_NAME, `${sessionId}.json`);
}

function autonomousLogDir(stateDir) {
  return join(stateDir, AUTONOMOUS_DIR_NAME, "logs");
}

/**
 * Initialize or resume an autonomous session.
 * Returns { sessionId, state, isResume }.
 */
export function initAutonomousSession(stateDir, now = () => new Date()) {
  const timestamp = utcStamp(now());
  const randomSuffix = randomBytes(4).toString('hex');
  const sessionId = `auto-${timestamp}-${randomSuffix}`;
  const stateFile = autonomousStateFile(stateDir, sessionId);
  
  const state = {
    sessionId,
    startedAt: now().toISOString(),
    lastTickAt: null,
    ticks: 0,
    successfulNights: [],
    failedNights: [],
    currentEpoch: null,
    currentStatus: null,
    completedAt: null,
    abandonedAt: null
  };
  
  writeJsonAtomic(stateFile, state);
  return { sessionId, state, isResume: false };
}

/**
 * Resume an autonomous session from checkpoint.
 * If the checkpoint doesn't exist or is invalid, start fresh.
 */
export function resumeAutonomousSession(stateDir, sessionId) {
  const stateFile = autonomousStateFile(stateDir, sessionId);
  const saved = readJson(stateFile);
  
  if (!saved) {
    return null; // Session not found
  }
  
  // Don't resume if already completed or abandoned
  if (saved.completedAt || saved.abandonedAt) {
    return null;
  }
  
  return { sessionId, state: saved, isResume: true };
}

/**
 * Update session state checkpoint.
 */
function saveSessionState(stateDir, sessionId, state) {
  const stateFile = autonomousStateFile(stateDir, sessionId);
  writeJsonAtomic(stateFile, state);
}

/**
 * Run the autonomous workflow (15 minutes by default).
 * 
 * Configuration:
 * - config.nightShiftDurationMinutes: how long to run (default 15)
 * - config.scanIntervalMinutes: delay between ticks (default 10)
 * 
 * Returns { sessionId, startedAt, endedAt, ticks, succeeded, failed, reason }.
 */
export async function runAutonomous(config, { resumeSessionId = null, now = () => new Date(), propose } = {}) {
  const durationMs = config.nightShiftDurationMinutes * 60 * 1000;
  const intervalMs = config.scanIntervalMinutes * 60 * 1000;
  
  // Initialize or resume session
  let session;
  if (resumeSessionId) {
    session = resumeAutonomousSession(config.stateDir, resumeSessionId);
    if (!session) {
      return {
        sessionId: resumeSessionId,
        reason: "session_not_found",
        success: false
      };
    }
  } else {
    session = initAutonomousSession(config.stateDir, now);
  }
  
  const { sessionId, state, isResume } = session;
  const startTime = new Date(state.startedAt).getTime();
  const log = createRunLog(config.runsDir, `autonomous-${sessionId}`, now);
  
  log.write("info", "autonomous", isResume ? "resumed session" : "started session", {
    sessionId,
    durationMinutes: config.nightShiftDurationMinutes,
    intervalMinutes: config.scanIntervalMinutes
  });
  
  // Initialize schedule if needed
  initSchedule(config.stateDir, config.scheduleHourUtc, now());
  
  // Ends the session: writes proposals, session state and report, and reports one clear outcome.
  const complete = (reason, elapsedMs) => {
    state.completedAt = now().toISOString();
    saveSessionState(config.stateDir, sessionId, state);
    const analysis = finalizeAnalysis(config, { sessionId, state, now });
    log.write(analysis.outcome === "ANALYSIS_FAILED" ? "error" : "info", "autonomous", "session ended", {
      reason,
      outcome: analysis.outcome,
      proposalCount: analysis.proposalCount,
      reportError: analysis.reportError,
      duration: `${(elapsedMs / 1000 / 60).toFixed(1)} minutes`,
      ticks: state.ticks,
      succeeded: state.successfulNights.length,
      failed: state.failedNights.length
    });
    return {
      sessionId,
      startedAt: state.startedAt,
      endedAt: state.completedAt,
      ticks: state.ticks,
      succeeded: state.successfulNights.length,
      failed: state.failedNights.length,
      proposalCount: analysis.proposalCount,
      proposalDir: analysis.proposalDir,
      outcome: analysis.outcome,
      reason,
      success: analysis.outcome !== "ANALYSIS_FAILED"
    };
  };

  // With NIGHT_SHIFT_RUN_ON_START a fresh session runs one night at once instead of waiting for the
  // schedule slot, then ends. A clean CI runner has no schedule history, so nothing would be due.
  const runOnStart =
    Boolean(config.nightShiftRunOnStart) && !isResume && state.ticks === 0 &&
    state.successfulNights.length === 0 && state.failedNights.length === 0;

  try {
    while (true) {
      const elapsed = now().getTime() - startTime;
      const remaining = durationMs - elapsed;
      
      if (remaining <= 0) {
        return complete("duration_expired", elapsed);
      }
      
      // Check if a night is due
      const due = runOnStart
        ? { due: true, epoch: epochIdFor(now()), dueAt: null, forced: true }
        : checkDue(readJson(scheduleFile(config.stateDir)), now());
      
      if (due.due) {
        log.write("info", "autonomous", "night due, starting tick", { epoch: due.epoch });
        
        try {
          // Run the night
          const result = await runNight(config, due.epoch, { now, propose });
          
          state.currentEpoch = due.epoch;
          state.currentStatus = result.status;
          state.lastTickAt = now().toISOString();
          state.ticks += 1;
          
          if (result.status === "succeeded" || result.status === "already_finished") {
            if (due.dueAt) markNightDone(config.stateDir, due.dueAt);
            state.successfulNights.push({ epoch: due.epoch, status: result.status });
            log.write("info", "autonomous", "night completed", {
              epoch: due.epoch,
              status: result.status,
              logFile: result.logFile
            });
          } else {
            state.failedNights.push({ epoch: due.epoch, status: result.status, error: result.error });
            log.write("error", "autonomous", "night failed", {
              epoch: due.epoch,
              status: result.status,
              error: result.error,
              logFile: result.logFile
            });
          }
          
          saveSessionState(config.stateDir, sessionId, state);
        } catch (error) {
          log.write("error", "autonomous", "tick threw", {
            error: error.message,
            epoch: due.epoch
          });
          state.failedNights.push({
            epoch: due.epoch,
            status: "crashed",
            error: error.message
          });
          saveSessionState(config.stateDir, sessionId, state);
        }
      } else {
        log.write("info", "autonomous", "night not due", {
          reason: due.reason,
          nextRunAt: due.nextRunAt
        });
      }
      
      if (due.forced) return complete("run_on_start_completed", now().getTime() - startTime);

      // Sleep until next tick (or until duration expires, whichever is sooner)
      const sleepMs = Math.min(intervalMs, Math.max(0, remaining - 1000));
      if (sleepMs > 0) {
        log.write("info", "autonomous", "sleeping", {
          sleepMs,
          remainingMs: remaining - sleepMs
        });
        await new Promise(resolve => setTimeout(resolve, sleepMs));
      }
    }
  } catch (error) {
    state.abandonedAt = now().toISOString();
    saveSessionState(config.stateDir, sessionId, state);
    log.write("error", "autonomous", "session abandoned", { error: error.message });
    recordSessionState(config, sessionId, {
      status: "failed",
      outcome: "ANALYSIS_FAILED",
      proposalCount: 0,
      startedAt: state.startedAt,
      finishedAt: state.abandonedAt,
      error: error.message
    });
    
    return {
      sessionId,
      startedAt: state.startedAt,
      endedAt: state.abandonedAt,
      ticks: state.ticks,
      succeeded: state.successfulNights.length,
      failed: state.failedNights.length,
      reason: "error",
      outcome: "ANALYSIS_FAILED",
      proposalCount: 0,
      error: error.message,
      success: false
    };
  }
}
