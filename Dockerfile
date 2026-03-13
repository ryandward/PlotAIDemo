### Stage 1: R environment (only rebuilds when package list changes) ─
FROM rocker/r-ver:4.5.0 AS r-env

RUN apt-get update && apt-get install -y --no-install-recommends \
    libcurl4-openssl-dev libssl-dev libxml2-dev \
    libfontconfig1-dev libharfbuzz-dev libfribidi-dev \
    libtiff-dev libpng-dev libjpeg-dev \
    libicu-dev \
    cmake pkg-config && \
    rm -rf /var/lib/apt/lists/*

ENV NOT_CRAN=true

# stringi must compile from source to link against the system ICU
RUN Rscript -e 'install.packages("stringi", repos="https://cran.r-project.org")'

COPY r-packages.txt install-r-packages.R ./
RUN Rscript install-r-packages.R

### Stage 2: Build the frontend ────────────────────────────────────
FROM node:22-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run build

### Stage 3: Production image ─────────────────────────────────────
FROM r-env

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates && \
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && \
    apt-get install -y --no-install-recommends nodejs && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY server.js r-worker.R r-packages.txt ./
COPY public/data ./public/data

EXPOSE 3000
CMD ["node", "server.js"]
