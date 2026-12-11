#!/usr/bin/env bash
# Registers a domain with Route 53, reusing the contact details of a domain
# you already own in this account. Route 53 creates the hosted zone itself.
#
#   AWS_PROFILE=siebland-prod-admin deploy/aws/register-domain.sh noisegoblin.click [existing-domain]
#
# Shows the price and asks before spending anything. Where there is no
# terminal to answer on, it stops after the summary; add --yes to buy.
set -euo pipefail

confirmed=no
args=()
for arg in "$@"; do
  if [ "$arg" = "--yes" ]; then confirmed=yes; else args+=("$arg"); fi
done
set -- "${args[@]}"

domain=${1:?domain to register, e.g. noisegoblin.click}
template=${2:-}
r53="aws route53domains --region us-east-1"

availability=$($r53 check-domain-availability --domain-name "$domain" --query Availability --output text)
if [ "$availability" != "AVAILABLE" ]; then
  echo "$domain is not available ($availability). Try another name." >&2
  exit 1
fi

tld=${domain##*.}
price=$($r53 list-prices --tld "$tld" \
  --query 'Prices[0].[RegistrationPrice.Price,RegistrationPrice.Currency,RenewalPrice.Price]' --output text)
read -r cost currency renewal <<<"$price"

if [ -z "$template" ]; then
  template=$($r53 list-domains --query 'Domains[0].DomainName' --output text)
fi
if [ -z "$template" ] || [ "$template" = "None" ]; then
  echo "No existing domain to copy contact details from. Pass one as the second argument." >&2
  exit 1
fi

contact=$(mktemp)
trap 'rm -f "$contact"' EXIT
$r53 get-domain-detail --domain-name "$template" --query AdminContact --output json >"$contact"

echo "Domain:   $domain (available)"
echo "Price:    $cost $currency for the first year, then $renewal $currency a year"
echo "Contact:  copied from $template, hidden from public WHOIS"
if [ "$confirmed" != "yes" ]; then
  if [ ! -t 0 ]; then
    echo "Nothing registered. Run again with --yes to buy it."
    exit 0
  fi
  read -rp "Register it? [y/N] " answer
  [ "$answer" = "y" ] || { echo "Nothing registered."; exit 0; }
fi

operation=$($r53 register-domain --domain-name "$domain" --duration-in-years 1 --auto-renew \
  --admin-contact "file://$contact" --registrant-contact "file://$contact" --tech-contact "file://$contact" \
  --privacy-protect-admin-contact --privacy-protect-registrant-contact --privacy-protect-tech-contact \
  --query OperationId --output text)
echo "Submitted (operation $operation). Waiting for it to finish; this usually takes a few minutes."

while :; do
  status=$($r53 get-operation-detail --operation-id "$operation" --query Status --output text)
  case "$status" in
    SUCCESSFUL) break ;;
    FAILED | ERROR)
      $r53 get-operation-detail --operation-id "$operation" --query Message --output text >&2
      exit 1
      ;;
  esac
  sleep 20
done

zone=$(aws route53 list-hosted-zones-by-name --dns-name "$domain." --max-items 1 \
  --query 'HostedZones[0].Id' --output text | sed 's|/hostedzone/||')
echo "Registered. Hosted zone id: $zone"
echo
echo "Next:  deploy/aws/setup-secrets.sh"
echo "Then:  deploy/aws/deploy.sh $zone $domain room.$domain"
