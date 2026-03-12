# syntax=docker/dockerfile:1

### Stage 1: Build the frontend ────────────────────────────────────
FROM node:22-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --include=dev

COPY . .
RUN npm run build

### Stage 2: Production image ─────────────────────────────────────
FROM node:22-slim

# System deps for R + arrow + graphics
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    r-base r-base-dev \
    libcurl4-openssl-dev libssl-dev libxml2-dev \
    libfontconfig1-dev libharfbuzz-dev libfribidi-dev \
    libtiff-dev libpng-dev libjpeg-dev \
    cmake pkg-config

# R packages — cache compiled objects across builds
RUN --mount=type=cache,target=/tmp/R-pkg-cache \
    Rscript -e "install.packages(c('tidyverse','reshape2','pheatmap','ggrepel','ggridges','viridis','ggpubr','ggsignif','arrow'), repos='https://cloud.r-project.org', destdir='/tmp/R-pkg-cache')"

WORKDIR /app

# Production deps only
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

# Built frontend from stage 1
COPY --from=builder /app/dist ./dist

# Server + parquet data
COPY server.js ./
COPY public/data ./public/data

EXPOSE 3000
CMD ["node", "server.js"]
