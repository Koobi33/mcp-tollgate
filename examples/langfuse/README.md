Local Langfuse for viewing mcp-tollgate traces.
# Uses the official Langfuse self-hosting compose file; see https://langfuse.com/self-hosting/docker-compose
# Quick start:
#   curl -fsSL https://raw.githubusercontent.com/langfuse/langfuse/main/docker-compose.yml -o langfuse.yml
#   docker compose -f langfuse.yml up -d
# Then open http://localhost:3000, create a project, copy its public and secret keys,
# and set tracing.headers.Authorization in gateway.yaml to:
#   "Basic " + base64("<public_key>:<secret_key>")
