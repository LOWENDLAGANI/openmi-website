# Openmi OpenAI-Compatible API Reference

Canonical URL: https://www.openmi.space/docs/api
Models catalog: https://www.openmi.space/models
Manage API keys: https://www.openmi.space/dashboard

## Overview

Openmi provides an OpenAI-compatible HTTP API so you can call curated AI models from any OpenAI SDK, IDE extension, script, or agent using your Openmi API credit balance.

- **Base URL:** `https://www.openmi.space/api/v1`
- **Chat Completions:** `POST https://www.openmi.space/api/v1/chat/completions`
- **List Models:** `GET https://www.openmi.space/api/v1/models`
- **Authentication:** `Authorization: Bearer opm_live_...`
- **Streaming:** Supported (`"stream": true` Server-Sent Events)
- **CORS:** Enabled (`Access-Control-Allow-Origin: *`)

## Creating an API Key

1. Sign in at https://www.openmi.space/dashboard.
2. Open the **API Keys** tab.
3. Create one or more named keys (optionally with an expiration date). Keys use the `opm_live_` prefix.
4. Top up your API credit balance via SociaBuzz or PayGate if needed.

## Safety & Spend Protection

- **Prompt budget check:** Verifies your credit balance before forwarding upstream.
- **`max_tokens` cap:** Automatically caps maximum affordable completion tokens based on remaining balance.
- **Mid-stream balance auto-cutoff:** Stops streaming cleanly if balance reaches zero mid-response, preventing surprise overages.
- **Request history:** Full per-request usage and cost history is visible in the Dashboard.

## Examples

### cURL
```bash
curl https://www.openmi.space/api/v1/chat/completions \
  -H "Authorization: Bearer opm_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "messages": [
      {"role": "system", "content": "You are a concise coding assistant."},
      {"role": "user", "content": "Write a bash one-liner to find the 10 largest files."}
    ],
    "stream": false
  }'
```

### Node.js / TypeScript (OpenAI SDK)
```js
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.OPENMI_API_KEY, // opm_live_...
  baseURL: "https://www.openmi.space/api/v1",
});

const completion = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Hello from Openmi API!" }],
});
console.log(completion.choices[0].message.content);
```

### Python (OpenAI SDK)
```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["OPENMI_API_KEY"],
    base_url="https://www.openmi.space/api/v1",
)

res = client.chat.completions.create(
    model="gpt-4o-mini",
    messages=[{"role": "user", "content": "Hello from Openmi API!"}],
)
print(res.choices[0].message.content)
```

### List Available Models
```bash
curl https://www.openmi.space/api/v1/models \
  -H "Authorization: Bearer opm_live_YOUR_KEY"
```
