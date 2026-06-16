# @yome/seeyon-oa

Yome skill for connecting to Seeyon / 致远 OA systems.

The command domain is `seeyon-oa`, not `oa`, so it can coexist with other OA
connectors such as `weaver-oa`, `landray-oa`, or customer-private skills.

## Commands

```bash
seeyon-oa probe
seeyon-oa config.show
seeyon-oa todo.list --limit=20
seeyon-oa todo.get <todoId>
seeyon-oa approve <todoId> --action=agree --comment="同意" --confirm=true
seeyon-oa workflow.status <instanceId>
seeyon-oa workflow.start --template=expense --form=@expense.json --confirm=true
seeyon-oa user.find "张三"
seeyon-oa attachment.download <fileId> --path=./attachment.bin
seeyon-oa raw.request GET /custom/api/path
```

Mutating actions (`approve`, `workflow.start`, and non-GET `raw.request`) require
`--confirm=true` by default. Use `--dry-run=true` to preview the URL and body
without sending the request.

## Configuration

Use environment variables for simple deployments:

```bash
export YOME_SEEYON_OA_BASE_URL="https://oa.example.com"
export YOME_SEEYON_OA_TOKEN="..."
export YOME_SEEYON_OA_TOKEN_HEADER="token"
```

For username/password login:

```bash
export YOME_SEEYON_OA_BASE_URL="https://oa.example.com"
export YOME_SEEYON_OA_USERNAME="agent-user"
export YOME_SEEYON_OA_PASSWORD="secret"
export YOME_SEEYON_OA_AUTH_MODE="login"
```

For customer-specific endpoint mappings, provide a profile JSON through
`YOME_SEEYON_OA_CONFIG` or per call with `--config=./profile.json`:

```json
{
  "baseUrl": "https://oa.example.com",
  "auth": {
    "mode": "token",
    "token": "replace-me",
    "tokenHeader": "token"
  },
  "endpoints": {
    "probe": { "method": "GET", "path": "/seeyon/rest/org/currentUser" },
    "todo.list": {
      "method": "GET",
      "path": "/seeyon/rest/affair/pending",
      "query": { "limit": "{limit}", "offset": "{offset}", "keyword": "{keyword}" }
    },
    "todo.get": { "method": "GET", "path": "/seeyon/rest/affair/{todoId}" },
    "approve": { "method": "POST", "path": "/seeyon/rest/affair/{todoId}/approve" },
    "workflow.status": { "method": "GET", "path": "/seeyon/rest/workflow/{instanceId}" },
    "workflow.start": { "method": "POST", "path": "/seeyon/rest/workflow/start" },
    "user.find": {
      "method": "GET",
      "path": "/seeyon/rest/org/member",
      "query": { "keyword": "{keyword}", "limit": "{limit}" }
    },
    "attachment.download": {
      "method": "GET",
      "path": "/seeyon/rest/attachment/{fileId}",
      "response": "binary"
    }
  }
}
```

If the deployment uses a login endpoint, the profile can define token extraction:

```json
{
  "baseUrl": "https://oa.example.com",
  "auth": {
    "mode": "login",
    "username": "agent-user",
    "password": "secret",
    "tokenHeader": "token",
    "tokenJsonPath": "id",
    "tokenTtlSeconds": 7200
  },
  "endpoints": {
    "token": {
      "method": "POST",
      "path": "/seeyon/rest/token/{username}/{password}"
    }
  }
}
```

The backend caches login tokens under
`~/.yome/state/@yome/seeyon-oa/session.json` (or `YOME_STATE_HOME`).

## Backend

The initial backend is dependency-free Node.js:

```
backends/node/src/index.mjs
```

It uses Node `fetch`, supports Linux/macOS/Windows, and is designed for private
B-side deployments where endpoint paths and form mappings are customer-specific.
