# 同梱 FFmpeg（バイナリは git 管理外）

このディレクトリに `ffmpeg` / `ffprobe`（Windows は `.exe`）を置く。

```bash
# 実行中 OS 向け
npm run deps:ffmpeg

# Windows PC 配布用
npm run deps:ffmpeg -- --platform=win32
```

取得元:
- Windows: gyan.dev essentials
- macOS: evermeet.cx

Electron パッケージ時は `electron-builder.yml` の `extraResources` で `resources/ffmpeg` → `ffmpeg` にコピーされる。
