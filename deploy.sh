#!/usr/bin/env bash
# Deploy SUPER SMASH BHS to Cloud Run with the settings that matter for multiplayer lag.
# Run from this folder:   bash deploy.sh        (needs the gcloud CLI, logged in, project selected)
#
#  --execution-environment gen2   Google's docs: gen2 has faster network performance, ESPECIALLY WITH PACKET LOSS. Left on "default" Cloud Run may pick gen1
#                                 (gVisor), whose TCP stack handles a lossy Wi-Fi / school network worse: that is the kind of thing that shows up as 1-4 second ping spikes.
#  --concurrency 1000             Default is 80 concurrent connections per instance. Every player holds TWO sockets (game + presence), so with max-instances 1
#                                 only ~40 players fit before new connections get queued / refused. 1000 is Cloud Run's maximum.
#  --min-instances 1              No cold start: the first player of the day doesn't wait for the instance to boot. (Idle min instances are billed at a low rate;
#                                 remove this line if you would rather pay nothing while nobody plays.)
#  --max-instances 1              REQUIRED: lobbies / matches live in this one process's memory, a second instance would split the player base in two.
#  --cpu-boost                    extra CPU while the instance starts.
#  --timeout 3600                 websocket connections are cut at the request timeout; 60 min is the maximum.
# Do NOT turn on HTTP/2 end-to-end (Google: breaks WebSockets).
set -e
SERVICE="${1:-smashbhs}"
gcloud run deploy "$SERVICE" --source . --region us-east4 --allow-unauthenticated \
  --execution-environment gen2 --cpu 1 --memory 512Mi --cpu-boost \
  --min-instances 1 --max-instances 1 --concurrency 1000 --timeout 3600
echo
echo "Deployed. Health: <service url>/health   Live numbers (players, matches, server stall time): <service url>/stats"
