#!/bin/sh
# cut.sh <name> [fps] [width] : /tmp/flax-demo/raw/<name>.json → docs/media/<name>.gif
set -eu
cd "$(dirname "$0")/../.."
n=$1; fps=${2:-12}; w=${3:-1080}
RAW="/tmp/flax-demo/raw"
mkdir -p docs/media
f=$(python3 -c "import json;d=json.load(open('$RAW/$n.json'));print(d['file'])")
dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f")
read ss t <<X
$(python3 -c "import json;d=json.load(open('$RAW/$n.json'));L=d['to']-d['from'];print(max(0,$dur-L-0.12), L)")
X
ffmpeg -loglevel error -y -ss "$ss" -t "$t" -i "$f" \
  -vf "${SPEED:+setpts=PTS/$SPEED,}fps=$fps,scale=$w:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" \
  "docs/media/$n.gif"
ls -lh "docs/media/$n.gif"; echo "ss=$ss len=$t dur=$dur"
