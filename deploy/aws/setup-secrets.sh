#!/usr/bin/env bash
# Stores the Discord credentials in SSM Parameter Store, encrypted, and
# generates the secret the wake function and the bot share. Safe to re-run:
# press Enter to keep a value that is already stored.
#
#   AWS_PROFILE=siebland-prod-admin AWS_REGION=ca-central-1 deploy/aws/setup-secrets.sh
set -euo pipefail

prefix=${PARAMETER_PREFIX:-/soundscape}
region=${AWS_REGION:-$(aws configure get region)}

exists() {
  aws ssm get-parameter --region "$region" --name "$prefix/$1" --query Parameter.Name --output text >/dev/null 2>&1
}

store() {
  aws ssm put-parameter --region "$region" --type SecureString --overwrite \
    --name "$prefix/$1" --value "$2" >/dev/null
  echo "  stored $prefix/$1"
}

ask() {
  local name=$1 label=$2 value
  if exists "$name"; then
    read -rsp "$label (stored already; Enter keeps it): " value
  else
    read -rsp "$label: " value
  fi
  echo
  if [ -n "$value" ]; then
    store "$name" "$value"
  elif ! exists "$name"; then
    echo "  $name is required." >&2
    exit 1
  fi
}

echo "From https://discord.com/developers/applications -> your application:"
ask discord-token 'Bot token (Bot tab -> Reset Token)'
ask client-id 'Application ID (General Information)'
ask public-key 'Public key (General Information)'
ask client-secret 'Client secret (OAuth2 tab)'

if ! exists internal-secret; then
  store internal-secret "$(openssl rand -hex 32)"
fi
echo "Done."
