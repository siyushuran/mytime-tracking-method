// Package webui 内嵌前端构建产物（Vite 输出到 internal/webui/dist）。
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var raw embed.FS

// FS 返回去掉 dist 前缀的静态文件系统。
func FS() (fs.FS, error) { return fs.Sub(raw, "dist") }
