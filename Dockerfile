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
COPY public/ public/
COPY package*.json ./
COPY --from=builder /app/node_modules node_modules/

# Create state directory
RUN mkdir -p state/autonomous/logs state/epochs

# Health check
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e \"require('node:http').get('http://localhost:' + (process.env.DASHBOARD_PORT || 3000) + '/api/info', (res) => process.exit(res.statusCode === 200 ? 0 : 1))\"

# Expose dashboard port
EXPOSE 3000

# Default command: start dashboard
CMD [\"node\", \"src/dashboard-server.mjs\"]
