#!/bin/bash
# Runs on the EC2 instance, from the checked-out repository, to (re)build and
# (re)start Soundscape. /usr/local/bin/soundscape-deploy pulls the code and
# then calls this, so changes here take effect on the next deploy.
set -euo pipefail

# Written once by the stack: AWS_REGION, PARAMETER_PREFIX, ROOM_HOSTNAME, ENTRY_HOSTNAME.
source /etc/soundscape.env
cd "$(dirname "$0")/../.."

param() {
  aws ssm get-parameter --region "$AWS_REGION" --with-decryption \
    --name "$PARAMETER_PREFIX/$1" --query Parameter.Value --output text
}

umask 077
cat > .env <<ENV
DISCORD_TOKEN=$(param discord-token)
CLIENT_ID=$(param client-id)
CLIENT_SECRET=$(param client-secret)
INTERNAL_SECRET=$(param internal-secret)
PUBLIC_HOSTNAME=$ROOM_HOSTNAME
ENTRY_URL=https://$ENTRY_HOSTNAME
ENV

# Amazon Linux ships Docker without the buildx plugin that `compose build`
# insists on, so the image is built with the classic builder instead.
DOCKER_BUILDKIT=0 docker build -t soundscape-app .
docker compose -f docker-compose.yml -f deploy/aws/compose.aws.yml up -d --no-build --remove-orphans
docker image prune -f
