FROM node:24-slim

WORKDIR /app

# canvas (Cairo/Pango) 需要的 runtime 與字型設定檔，
# 缺 fontconfig 會在繪字時噴 "Fontconfig error: Cannot load default config file"
RUN apt-get update && apt-get install -y --no-install-recommends \
      fontconfig \
      fonts-noto-cjk \
      libcairo2 \
      libpango-1.0-0 \
      libpangocairo-1.0-0 \
      libjpeg62-turbo \
      libgif7 \
      librsvg2-2 \
    && rm -rf /var/lib/apt/lists/*

# 先複製 package.json 以利 docker layer cache
COPY package.json ./

# build 需要 devDependencies（typescript），裝完整份，build 完再 prune 掉。
# 不改 multi-stage：canvas / @resvg/resvg-js 是原生模組，跨 stage 複製
# node_modules 容易踩到 ABI 與系統函式庫問題，單階段 + prune 最安全。
RUN npm install

COPY . .

RUN npm run build && npm prune --omit=dev

# --enable-source-maps 讓 stack trace 指回 src/ 的行號而不是 dist/
CMD ["node", "--enable-source-maps", "dist/index.js"]
