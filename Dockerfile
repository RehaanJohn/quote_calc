FROM node:22-bookworm-slim AS node
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl xvfb xauth libgtk-3-0t64 libwebkit2gtk-4.1-0 \
    libglu1-mesa libgl1 libegl1 libgomp1 libsecret-1-0 libnss3 libasound2t64 \
    libfuse2t64 libgbm1 libxss1 libxtst6 libxrender1 libxrandr2 libxi6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
# Extract without invoking the static AppImage runtime (works under emulation too).
RUN apt-get update && apt-get install -y --no-install-recommends python3 squashfs-tools \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/extract-appimage.py /tmp/extract-appimage.py
ARG TARGETARCH=amd64
ARG ORCA_URL=https://github.com/OrcaSlicer/OrcaSlicer/releases/download/v2.4.2/OrcaSlicer_Linux_AppImage_Ubuntu2404_V2.4.2.AppImage
ARG ORCA_SHA256=d12fb8c8eac1aecd2dfb6377acd48f994f8fa439ed5292fa532dd82880f029fd
RUN test "$TARGETARCH" = "amd64" && curl -fL "$ORCA_URL" -o /tmp/orca.AppImage \
    && echo "$ORCA_SHA256  /tmp/orca.AppImage" | sha256sum -c - \
    && python3 /tmp/extract-appimage.py /tmp/orca.AppImage /opt/orca \
    && rm /tmp/orca.AppImage /tmp/extract-appimage.py
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && useradd --create-home --uid 10001 quote
COPY --chown=quote:quote src ./src
COPY --chown=quote:quote config ./config
COPY --chown=quote:quote presets ./presets
ENV NODE_ENV=production PORT=8080 ORCA_BIN=/opt/orca/AppRun ORCA_USE_XVFB=true LIBGL_ALWAYS_SOFTWARE=1
USER quote
EXPOSE 8080
CMD ["node", "src/server.js"]
