import { loadConfig } from './src/config.mjs';
import { runAutonomous } from './src/autonomous.mjs';

const config = loadConfig();

// Override for testing: 10 seconds duration, 2 second scan interval
config.nightShiftDurationHours = 10 / 3600; // ~10 seconds
config.scanIntervalMinutes = 2 / 60; // ~2 seconds

console.log('Starting autonomous workflow test...');
console.log('Duration:', config.nightShiftDurationHours * 3600, 'seconds');
console.log('Scan interval:', config.scanIntervalMinutes * 60, 'seconds');

try {
  const result = await runAutonomous(config);
  console.log('\n=== Test Result ===');
  console.log(JSON.stringify(result, null, 2));
  
  if (result.success) {
    console.log('\nAutonomous workflow test PASSED');
    process.exit(0);
  } else {
    console.log('\nAutonomous workflow test FAILED');
    process.exit(1);
  }
} catch (error) {
  console.error('Test threw:', error.message);
  process.exit(1);
}
