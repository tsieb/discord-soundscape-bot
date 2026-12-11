#!/usr/bin/env bash
# Creates or updates the Soundscape stack.
#
#   deploy/aws/deploy.sh <hosted-zone-id> <entry-hostname> <room-hostname> [extra Key=Value overrides]
#
# Uses whatever AWS credentials and region are active (AWS_PROFILE, AWS_REGION).
# The identity must be allowed to create IAM roles.
set -euo pipefail

zone=${1:?hosted zone id, e.g. Z0123456789ABC}
entry=${2:?entry hostname, e.g. noisegoblin.click}
room=${3:?room hostname, e.g. room.noisegoblin.click}
shift 3

here=$(cd "$(dirname "$0")" && pwd)
region=${AWS_REGION:-$(aws configure get region)}
account=$(aws sts get-caller-identity --query Account --output text)
bucket="soundscape-deploy-${account}-${region}"
stack=${STACK_NAME:-soundscape}

for name in discord-token client-id client-secret public-key internal-secret; do
  aws ssm get-parameter --region "$region" --name "/soundscape/$name" --query Parameter.Name --output text >/dev/null \
    || { echo "Missing SSM parameter /soundscape/$name. See docs/DEPLOYING.md." >&2; exit 1; }
done

aws s3api head-bucket --bucket "$bucket" 2>/dev/null \
  || aws s3 mb "s3://$bucket" --region "$region"

# A stack whose very first creation failed is an empty shell that cannot be
# updated; clear it away so this run can create it afresh.
status=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
  --query 'Stacks[0].StackStatus' --output text 2>/dev/null || true)
if [ "$status" = "ROLLBACK_COMPLETE" ]; then
  echo "Removing the failed first attempt at $stack."
  aws cloudformation delete-stack --region "$region" --stack-name "$stack"
  aws cloudformation wait stack-delete-complete --region "$region" --stack-name "$stack"
fi

packaged=$(mktemp)
trap 'rm -f "$packaged"' EXIT
aws cloudformation package --region "$region" \
  --template-file "$here/soundscape.yml" --s3-bucket "$bucket" --output-template-file "$packaged" >/dev/null

aws cloudformation deploy --region "$region" --stack-name "$stack" \
  --template-file "$packaged" --capabilities CAPABILITY_IAM \
  --parameter-overrides "HostedZoneId=$zone" "EntryHostname=$entry" "RoomHostname=$room" "$@" \
  || {
    echo "The stack failed. Reasons:" >&2
    aws cloudformation describe-stack-events --region "$region" --stack-name "$stack" \
      --query 'StackEvents[?contains(ResourceStatus,`FAILED`) && ResourceStatusReason!=`Resource creation cancelled`].[LogicalResourceId,ResourceStatusReason]' \
      --output text >&2
    exit 1
  }

aws cloudformation describe-stacks --region "$region" --stack-name "$stack" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output table
