#!/bin/sh
# Makes the punchy 13.9 s Discord cut from the 25 s master, with original score and captions.
# Output is sized to stay under Discord's default 10 MB upload limit.
set -eu
cd "$(dirname "$0")/.."
SRC="clip/corpuscle-launch.mp4"
OUT="${1:-clip/corpuscle-short.mp4}"
TMP="${TMPDIR:-/tmp}/corpuscle-short"

python3 clip/short/score.py "$TMP.wav"

FILTER="[0:v]trim=start=3.6:end=14.0,setpts=PTS-STARTPTS[v0];[0:v]trim=start=19.0:end=22.5,setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0,fps=60,ass=clip/short/captions.ass[v]"
COLOR="-pix_fmt yuv420p -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 -x264-params colorprim=bt709:transfer=bt709:colormatrix=bt709"

ffmpeg -y -hide_banner -loglevel error -i "$SRC" \
  -filter_complex "$FILTER" -map "[v]" \
  -c:v libx264 -preset slow -b:v 4600k -maxrate 7200k -bufsize 11000k -pass 1 -passlogfile "$TMP" \
  $COLOR -r 60 -an -f null /dev/null

ffmpeg -y -hide_banner -loglevel error -i "$SRC" -i "$TMP.wav" \
  -filter_complex "$FILTER" -map "[v]" -map 1:a \
  -c:v libx264 -preset slow -b:v 4600k -maxrate 7200k -bufsize 11000k -pass 2 -passlogfile "$TMP" \
  $COLOR -r 60 \
  -c:a aac -b:a 128k -ar 48000 -ac 2 \
  -t 13.9 -movflags +faststart "$OUT"

ls -l "$OUT"
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate,nb_frames,codec_name,pix_fmt -show_entries format=duration,size,bit_rate -of default=nw=1 "$OUT"
