### Stage 1: R environment (only rebuilds when package list changes) ─
FROM node:22-slim AS r-env

RUN apt-get update && apt-get install -y --no-install-recommends \
    r-base r-base-dev \
    libcurl4-openssl-dev libssl-dev libxml2-dev \
    libfontconfig1-dev libharfbuzz-dev libfribidi-dev \
    libtiff-dev libpng-dev libjpeg-dev \
    cmake pkg-config && \
    rm -rf /var/lib/apt/lists/*

# R packages for figure rendering (bump comment to bust cache: v2)
RUN Rscript -e "install.packages(c('arrow','ggpubr','ggrepel','ggridges','ggsignif','pheatmap','reshape2','tidyverse','viridis'), repos='https://cloud.r-project.org')"

### Stage 2: Build the frontend ────────────────────────────────────
FROM node:22-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run build

### Stage 3: Production image ─────────────────────────────────────
FROM r-env

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY server.js ./
COPY public/data ./public/data

EXPOSE 3000
CMD ["node", "server.js"]
