import { parsePositiveInt } from './utils.mjs'

const DEFAULT_LINQTAB_URL = 'https://linqtab.com'
const MCP_PROTOCOL_VERSION = '2026-07-28'

export function normalizeBaseUrl(rawUrl) {
  const raw = (rawUrl || DEFAULT_LINQTAB_URL).trim()
  return raw.replace(/\/+$/, '').replace(/\/api(?:\/public\/v1|\/v1|\/mcp)?$/, '')
}

function parseMcpResponse(contentType, bodyText) {
  if (contentType.startsWith('text/event-stream')) {
    const dataLine = bodyText
      .split(/\r?\n/)
      .find((line) => line.startsWith('data: '))
      ?.slice('data: '.length)
    return JSON.parse(dataLine ?? '{}')
  }
  return JSON.parse(bodyText)
}

export async function callMcpTool(baseUrl, token, toolName, args, fetchImpl = fetch) {
  const res = await fetchImpl(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      'Mcp-Method': 'tools/call',
      'Mcp-Name': toolName,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': {
            name: 'linqtab-code-to-diagram',
            version: '0.1.0',
          },
        },
      },
    }),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`MCP ${toolName}: HTTP ${res.status} ${text.slice(0, 300)}`)
  }
  const rpc = parseMcpResponse(String(res.headers.get('content-type') ?? ''), text)
  if (rpc.error) {
    throw new Error(`MCP ${toolName} RPC error: ${JSON.stringify(rpc.error)}`)
  }
  const result = rpc.result ?? {}
  const firstText = result.content?.[0]?.text
  const parsed = firstText ? JSON.parse(firstText) : result
  if (result.isError) {
    throw new Error(`MCP ${toolName} failed: ${parsed.error ?? firstText ?? 'unknown error'}`)
  }
  return parsed
}

export async function pushPayload(payload, opts, env = process.env, fetchImpl = fetch) {
  const baseUrl = normalizeBaseUrl(env.LINQTAB_URL)
  const mcpToken = env.LINQTAB_TOKEN
  const apiToken = env.LINQTAB_API_TOKEN
  const productId =
    opts.productId ??
    (env.LINQTAB_PRODUCT_ID
      ? parsePositiveInt(env.LINQTAB_PRODUCT_ID, 'LINQTAB_PRODUCT_ID')
      : undefined)

  const transport = opts.transport ?? (mcpToken ? 'mcp' : apiToken ? 'public-api' : null)

  if (!transport) {
    throw new Error(
      'Set LINQTAB_TOKEN (for MCP /api/mcp) or LINQTAB_API_TOKEN (for Public API /api/public/v1) when using --push',
    )
  }

  if (transport === 'mcp') {
    if (!mcpToken) {
      throw new Error('LINQTAB_TOKEN env var is required for MCP transport')
    }
    let targetProductId = productId
    if (targetProductId === undefined) {
      const listed = await callMcpTool(baseUrl, mcpToken, 'list_projects', {}, fetchImpl)
      const projects = listed.data?.projects ?? listed.data?.items ?? listed.items ?? []
      if (projects.length === 1) {
        targetProductId = projects[0].productId ?? projects[0].id
      } else {
        const listHint = projects
          .map((p) => `${p.productId ?? p.id}:${p.name ?? p.codeName ?? 'project'}`)
          .join(', ')
        throw new Error(
          projects.length === 0
            ? 'No projects found via MCP list_projects; pass --product-id <id>'
            : `Multiple projects found (${listHint}); pass --product-id <id>`,
        )
      }
    }

    return callMcpTool(
      baseUrl,
      mcpToken,
      'draw_diagram',
      {
        ...payload,
        productId: targetProductId,
      },
      fetchImpl,
    )
  }

  if (transport === 'public-api') {
    const token = apiToken ?? mcpToken
    if (!token) {
      throw new Error('LINQTAB_API_TOKEN env var is required for public-api transport')
    }
    if (!productId) {
      throw new Error(
        'Public API --push requires --product-id <id> (or LINQTAB_PRODUCT_ID env var)',
      )
    }
    const res = await fetchImpl(`${baseUrl}/api/public/v1/products/${productId}/diagrams/import`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    if (!res.ok) {
      throw new Error(
        `POST /api/public/v1/products/${productId}/diagrams/import: HTTP ${res.status} ${text.slice(0, 300)}`,
      )
    }
    return JSON.parse(text)
  }

  throw new Error(`Unknown --transport "${transport}" (expected "mcp" or "public-api")`)
}
