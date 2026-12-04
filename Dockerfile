# Railway: this repo has no package.json, so Railway's default builder
# produces an image without Node. This Dockerfile provides Node 24
# and runs the prebuilt bundle exactly as render.yaml does.
FROM node:24
# System tools for the vendored A4 Auto Editor (auto-editor/server.js):
# ffmpeg renders the edits, yt-dlp fetches YouTube sources, unzip handles
# archives, and the DejaVu/Liberation fonts are used for burned-in captions.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg yt-dlp unzip fonts-dejavu-core fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY . .
EXPOSE 5000
CMD ["node", "server.mjs"]
