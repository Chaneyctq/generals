FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# 云托管在国内构建，用国内 npm 镜像
RUN npm config set registry https://registry.npmmirror.com && npm ci --omit=dev
COPY src ./src
ENV PORT=80
EXPOSE 80
CMD ["node", "src/index.js"]
