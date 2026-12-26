// The cases both copies of a server line's masking must pass: the core's (setup-detect.ts maskedParts, for Import) and
// the MCP servers extension's (extensions/mcp/masking.ts maskedParts, for its tab and paste preview). Test data only.
// Each: a command and its arguments (or an address alone), and the line shown.
// Made up, and put together here so no scanner takes one for a real key.
const FAKE = 'a1B2c3D4e5F6g7H8i9J0k1L2'

export const MASKED_LINE_CASES: [parts: string[], shown: string][] = [
  // Passwords, keys and tokens.
  [['/usr/local/bin/pg-mcp', 'postgres://me:hunter2@localhost/db'], '/usr/local/bin/pg-mcp postgres://me:•••@localhost/db'],
  [['https://mcp.example.com/sse?api_key=abc123&team=x'], 'https://mcp.example.com/sse?api_key=•••&team=x'],
  [['npx', '-y', 'server', '--token=abc123', '--port', '3000'], 'npx -y server --token=••• --port 3000'],
  [['npx', '-y', 'server', '--api-key', 'abc123', '-v'], 'npx -y server --api-key ••• -v'],
  [['npx', '-y', 'server', 'ghp_abcdefghijkl1234'], 'npx -y server •••'],
  [['env', 'API_KEY=abc123', 'node', 'server.js'], 'env API_KEY=••• node server.js'],
  // mcp-remote's headers, as one argument or split by an unquoted paste.
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization: Bearer abc123def456'], 'npx mcp-remote https://x.dev/mcp --header Authorization: Bearer •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization:Bearer abc123def456'], 'npx mcp-remote https://x.dev/mcp --header Authorization:Bearer •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization:', 'Bearer', 'abc123def456'], 'npx mcp-remote https://x.dev/mcp --header Authorization: Bearer •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization:Bearer', 'abc123def456'], 'npx mcp-remote https://x.dev/mcp --header Authorization:Bearer •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'X-API-Key: abc123def456'], 'npx mcp-remote https://x.dev/mcp --header X-API-Key: •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'X-API-Key:', 'abc123def456'], 'npx mcp-remote https://x.dev/mcp --header X-API-Key: •••'],
  [['curl-ish', '-H', 'Cookie: session=abc123def456'], 'curl-ish -H Cookie: •••'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header=Authorization: Bearer abc123def456'], 'npx mcp-remote https://x.dev/mcp --header=Authorization: Bearer •••'],
  // A token as the URL's user, and passwords with / or @ in them.
  [['https://tok3nvalue@host/mcp'], 'https://•••@host/mcp'],
  [['pg-mcp', 'postgres://u:p/ss@host/db'], 'pg-mcp postgres://u:•••@host/db'],
  [['pg-mcp', 'postgres://u:p@ss@host/db'], 'pg-mcp postgres://u:•••@host/db'],
  // A value with a space in it is one argument, masked whole.
  [['server', '--password', 'two words'], 'server --password •••'],
  [['server', '--token=two words'], 'server --token=•••'],
  // An argument that is a whole command (sh -c "…"): its words are masked like a line's.
  [['sh', '-c', 'npx server --token SEKRET99'], 'sh -c npx server --token •••'],
  [['cmd', '/c', 'npx s --api-key SEKRET99'], 'cmd /c npx s --api-key •••'],
  [['bash', '-lc', 'cd x && API_KEY=SEKRET99 node s.js'], 'bash -lc cd x && API_KEY=••• node s.js'],
  [['sh', '-c', 'psql postgres://a:SEKRET99@h/db && curl https://u:SEKRET99@k/x'], 'sh -c psql postgres://a:•••@h/db && curl https://u:•••@k/x'],
  [['sh', '-c', 'npx mcp-remote https://x.dev --header "Authorization: Bearer SEKRET99"'], 'sh -c npx mcp-remote https://x.dev --header "Authorization: Bearer •••"'],
  [['sh', '-c', "npx mcp-remote https://x.dev --header 'Authorization: Bearer SEKRET99'"], "sh -c npx mcp-remote https://x.dev --header 'Authorization: Bearer •••'"],
  [['sh', '-c', 'npx mcp-remote https://x.dev/mcp --header "Accept: text/html" && echo ${TOKEN} $API_KEY'], 'sh -c npx mcp-remote https://x.dev/mcp --header "Accept: text/html" && echo ${TOKEN} $API_KEY'],
  [['sh', '-c', 'npx -y @scope/server ssh://git@github.com/org/repo https://registry.example.com/@scope/pkg'], 'sh -c npx -y @scope/server ssh://git@github.com/org/repo https://registry.example.com/@scope/pkg'],
  // A secret-named variable passed through a flag, and secret keys in JSON.
  [['docker', 'run', '--env=API_KEY=SEKRET99', 'img'], 'docker run --env=API_KEY=••• img'],
  [['docker', 'run', '-e', 'API_KEY=SEKRET99', 'img'], 'docker run -e API_KEY=••• img'],
  [['s', '{"apiKey":"SEKRET99"}'], 's {"apiKey":"•••"}'],
  [['s', '{"name": "demo", "auth_token": "SEKRET99"}'], 's {"name": "demo", "auth_token": "•••"}'],
  // Secret-named values after ?, & or ; outside a URL.
  [['srv', 'a;token=SEKRET99'], 'srv a;token=•••'],
  [['srv', 'x?pwd=SEKRET99&page=2'], 'srv x?pwd=•••&page=2'],
  // Stand-ins aren't secrets: they stay readable.
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization:${AUTH_HEADER}'], 'npx mcp-remote https://x.dev/mcp --header Authorization:${AUTH_HEADER}'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization: Bearer ${TOKEN}'], 'npx mcp-remote https://x.dev/mcp --header Authorization: Bearer ${TOKEN}'],
  [['server', '--api-key', '$API_KEY'], 'server --api-key $API_KEY'],
  // Ordinary things stay as they are.
  [['npx', '-y', '@modelcontextprotocol/server-github'], 'npx -y @modelcontextprotocol/server-github'],
  [['https://mcp.linear.app/sse'], 'https://mcp.linear.app/sse'],
  [['npx', 'mcp-remote', 'https://x.dev/mcp', '--header', 'Accept: text/html'], 'npx mcp-remote https://x.dev/mcp --header Accept: text/html'],
  [['ssh-mcp', 'ssh://git@github.com/org/repo'], 'ssh-mcp ssh://git@github.com/org/repo'],
  [['http://localhost:3000/mcp'], 'http://localhost:3000/mcp'],
  [['https://registry.example.com/@scope/pkg'], 'https://registry.example.com/@scope/pkg'],
  [['https://host:8080/path/@me'], 'https://host:8080/path/@me'],
  // Can't be told from a path, so it shows (said in the comment by the code).
  [['https://hooks.example.com/abc123def456/mcp'], 'https://hooks.example.com/abc123def456/mcp'],
  // Each key shape known by its start, as an argument with no name to give it away.
  ...['ghu_', 'ghr_', 'xoxs-', 'npm_', 'hf_', 'lin_api_', 'sk_', 'sk_test_', 'pk_live_', 'pk_test_', 'pk_1234567_', 'rk_live_', 'rk_test_', 'ya29.', 'ya29.c.'].map(
    (start): [string[], string] => [['npx', '-y', 'server', `${start}${FAKE}`, '--port', '3000'], 'npx -y server ••• --port 3000'],
  ),
  [['docker', 'run', '-e', `REGISTRY=npm_${FAKE}`, 'img'], 'docker run -e REGISTRY=••• img'],
  [['sh', '-c', `HUB=hf_${FAKE} npx server`], 'sh -c HUB=••• npx server'],
  [[`https://mcp.example.com/lin_api_${FAKE}/mcp`], 'https://mcp.example.com/•••/mcp'],
  // Names that start the same way aren't keys.
  [['env', 'npm_config_registry=https://registry.npmjs.org/', 'npm_config_yes=true', 'npx', 'server'], 'env npm_config_registry=https://registry.npmjs.org/ npm_config_yes=true npx server'],
  [['uvx', 'hf_transfer', '--from', 'hf_hub_download_server==0.1.36'], 'uvx hf_transfer --from hf_hub_download_server==0.1.36'],
  [['db-mcp', 'pk_customer_orders_id', 'rk_monthly_revenue', 'sk_test_connection', 'lin_api_client_example'], 'db-mcp pk_customer_orders_id rk_monthly_revenue sk_test_connection lin_api_client_example'],
  [['node', '/srv/npm_packages/pk_build_output/ya29.js', './hf_models/readme.md'], 'node /srv/npm_packages/pk_build_output/ya29.js ./hf_models/readme.md'],
  [['npx', '-y', '@scope/npm_registry_server@1.2.3', 'risk-server', 'desk-booking-mcp'], 'npx -y @scope/npm_registry_server@1.2.3 risk-server desk-booking-mcp'],
]
