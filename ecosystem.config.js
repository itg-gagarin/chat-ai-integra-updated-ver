module.exports = {
  apps: [
    {
      name: 'integra-api',
      cwd: '/opt/chat-ai-integra/apps/api',
      script: 'dist/main.js',
      interpreter: '/usr/local/bin/node',
      node_args: '--env-file=/opt/chat-ai-integra/.env --enable-source-maps',

      exec_mode: 'fork',
      instances: 1,
      watch: false,
      autorestart: true,
      restart_delay: 5000,
      kill_timeout: 30000,

      time: true,
      merge_logs: true,
    },
    {
      name: 'integra-worker',
      cwd: '/opt/chat-ai-integra/apps/worker',
      script: 'dist/main.js',
      interpreter: '/usr/local/bin/node',
      node_args: '--env-file=/opt/chat-ai-integra/.env --enable-source-maps',

      exec_mode: 'fork',
      instances: 1,
      watch: false,
      autorestart: true,
      restart_delay: 5000,
      kill_timeout: 60000,

      time: true,
      merge_logs: true,
    },
  ],
};
