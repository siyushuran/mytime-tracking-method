# ---------- 前端构建 ----------
FROM node:22-alpine AS web
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
# vite outDir = ../internal/webui/dist，即 /src/internal/webui/dist
RUN npm run build

# ---------- 后端编译 ----------
FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN rm -rf internal/webui/dist
COPY --from=web /src/internal/webui/dist ./internal/webui/dist
ENV CGO_ENABLED=0
RUN go build -trimpath -ldflags="-s -w" -o /out/mytime .

# ---------- 运行时 ----------
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 mytime
ENV TZ=Asia/Shanghai \
    ADDR=:8080 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /out/mytime /app/mytime
RUN mkdir -p /data && chown -R mytime:mytime /data
USER mytime
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["/app/mytime"]
