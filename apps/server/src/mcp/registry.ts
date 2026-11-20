export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpConnectorDefinition {
  id: string;
  name: string;
  description: string;
  category: 'local' | 'web' | 'service';
  transport: 'builtin' | 'streamable-http' | 'stdio';
  status: 'available' | 'planned';
  tools: McpToolDefinition[];
  note?: string;
}

/**
 * MCP is modelled as a connector registry. The filesystem connector is a real,
 * sandboxed, read-only tool provider. Remote MCP (Streamable HTTP / stdio) is
 * intentionally scoped as planned: the adapter boundary is here, but the
 * client transport is not fabricated.
 */
export const CONNECTORS: McpConnectorDefinition[] = [
  {
    id: 'filesystem',
    name: 'Filesystem (read-only)',
    description: 'Минимальный встроенный коннектор: список и чтение файлов в изолированной папке профиля.',
    category: 'local',
    transport: 'builtin',
    status: 'available',
    tools: [
      {
        name: 'list_files',
        description: 'Список файлов в корне коннектора (до 2 уровней).',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'read_file',
        description: 'Прочитать текстовый файл (макс. 100 КБ).',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Относительный путь' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
    ],
  },
  {
    id: 'browser',
    name: 'Browser',
    description: 'Управление браузером через изолированный Playwright MCP.',
    category: 'web',
    transport: 'streamable-http',
    status: 'planned',
    tools: [],
    note: 'TODO: remote MCP transport + per-user secret storage. Не выдаётся за готовое.',
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Репозитории, issues и pull requests через официальный MCP.',
    category: 'service',
    transport: 'streamable-http',
    status: 'planned',
    tools: [],
    note: 'TODO: OAuth-токен на бэкенде, remote MCP client.',
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Поиск и чтение страниц рабочего пространства.',
    category: 'service',
    transport: 'streamable-http',
    status: 'planned',
    tools: [],
    note: 'TODO: remote MCP client.',
  },
];

export function getConnector(id: string): McpConnectorDefinition | undefined {
  return CONNECTORS.find((connector) => connector.id === id);
}
