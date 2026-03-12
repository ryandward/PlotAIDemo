FROM node:22-slim

# System deps for R + arrow + graphics
RUN apt-get update && apt-get install -y --no-install-recommends \
    r-base r-base-dev \
    libcurl4-openssl-dev libssl-dev libxml2-dev \
    libfontconfig1-dev libharfbuzz-dev libfribidi-dev \
    libtiff-dev libpng-dev libjpeg-dev \
    cmake pkg-config && \
    rm -rf /var/lib/apt/lists/*

# Pre-install R packages (cached layer — slow but one-time)
RUN Rscript -e "install.packages(c('tidyverse','reshape2','pheatmap','ggrepel','ggridges','viridis','ggpubr','ggsignif','arrow'), repos='https://cloud.r-project.org')"

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run build

RUN npm prune --omit=dev

EXPOSE 3000
CMD ["node", "server.js"]
