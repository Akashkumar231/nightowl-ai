# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

# Install build dependencies
RUN apk add --no-cache git

# Copy package files
COPY package*.json ./

# Install production dependencies
RUN npm ci --omit=dev --ignore-scripts

# Production stage
FROM node:22-alpine

WORKDIR /app

# Install runtime dependencies
RUN apk add --no-cache \
    git \
    openssh \
    ca-certificates

# Copy application code
COPY src/ src/
COPY package*.json ./
COPY --from=builder /app/node_modules node_modules/

# Create state directory with proper ownership
RUN mkdir -p state/autonomous/logs state/epochs && \
    chown -R node:node /app

# Run as non-root user
USER node

# Default command: run autonomous workflow
CMD ["node", "--env-file-if-exists=.env", "src/cli.mjs", "auto"]
