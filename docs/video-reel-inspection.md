# Video reel inspection on the production server

Reel uploads are verified on the Node.js application server with `ffprobe`. The
server checks the stored file's format and size and enforces the 60-second
duration limit before accepting it for review. Do not bypass this check.

On an Ubuntu/Debian server, install FFmpeg (which provides `ffprobe`):

```sh
sudo apt-get update
sudo apt-get install -y ffmpeg
command -v ffprobe
ffprobe -version
```

Confirm the PM2 service user can execute the binary. If `ffprobe` is not on
that process's `PATH`, set `VIDEO_REELS_FFPROBE_PATH` in the app's production
environment to the absolute path returned by `command -v ffprobe` (commonly
`/usr/bin/ffprobe`), then restart the correct PM2 app with its updated
environment:

```sh
pm2 restart <app-name> --update-env
```

The admin upload can then retry verification for the already-uploaded draft
while its upload page remains open. If that draft is no longer available,
upload the file again.
