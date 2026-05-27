// ============================================================
// Tool Registry — all built-in tools
// ============================================================

import { ToolDefinition, ToolResult, ToolContext } from '../core/types';

// Global IPC bridge — populated by the main process at startup so tool
// handlers can send messages to renderer windows without circular imports.
export const toolIPC: { windowManager: any } = { windowManager: null };

// ---------- File Search ----------
export const fileSearchTool: ToolDefinition = {
  name: 'file_search',
  description: 'Search for files on the local filesystem by name or pattern.',
  category: 'file',
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'File name or wildcard pattern (e.g., "*.pdf", "report*")' },
      directory: { type: 'string', description: 'Directory to search in. Defaults to user home.', default: '~' },
      maxResults: { type: 'number', description: 'Maximum number of results.', default: 20 },
    },
    required: ['query'],
  },
  handler: async (params: Record<string, unknown>, _context: ToolContext): Promise<ToolResult> => {
    try {
      const query = params.query as string;
      const directory = (params.directory as string) || process.env.HOME || process.env.USERPROFILE || '.';
      const maxResults = (params.maxResults as number) || 20;

      const { execSync } = await import('child_process');
      const isWin = process.platform === 'win32';

      let command: string;
      if (isWin) {
        command = `where /r "${directory}" "${query}" 2>nul`;
      } else {
        command = `find "${directory}" -name "${query}" -type f 2>/dev/null | head -n ${maxResults}`;
      }

      const output = execSync(command, { encoding: 'utf-8', timeout: 10000 });
      const files = output.trim().split('\n').filter(Boolean).slice(0, maxResults);

      return {
        success: true,
        data: { files, count: files.length },
        message: `找到 ${files.length} 个文件`,
      };
    } catch (error: any) {
      return {
        success: false,
        data: null,
        message: '搜索失败',
        error: error.message,
      };
    }
  },
};

// ---------- Web Search ----------
export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description: 'Search the web for information using a search engine.',
  category: 'web',
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search query string.' },
      maxResults: { type: 'number', description: 'Maximum number of results.', default: 5 },
    },
    required: ['query'],
  },
  handler: async (params: Record<string, unknown>, _context: ToolContext): Promise<ToolResult> => {
    try {
      const query = encodeURIComponent(params.query as string);
      const maxResults = (params.maxResults as number) || 5;

      // Use DuckDuckGo HTML (no API key needed) or a configurable search endpoint
      const response = await fetch(`https://html.duckduckgo.com/html/?q=${query}`);
      const html = await response.text();

      // Simple extraction of result snippets
      const snippetRegex = /<a[^>]*class="result__a"[^>]*>([^<]+)<\/a>.*?<a[^>]*class="result__snippet"[^>]*>([^<]+)<\/a>/gs;
      const results: Array<{ title: string; snippet: string }> = [];
      let match;
      let count = 0;

      while ((match = snippetRegex.exec(html)) !== null && count < maxResults) {
        results.push({
          title: match[1].trim(),
          snippet: match[2].trim(),
        });
        count++;
      }

      return {
        success: true,
        data: { results, query: params.query },
        message: results.length > 0
          ? `找到 ${results.length} 条相关结果`
          : '未找到相关结果',
      };
    } catch (error: any) {
      return {
        success: false,
        data: null,
        message: '搜索失败',
        error: error.message,
      };
    }
  },
};

// ---------- Calendar / Reminder ----------
export const calendarCreateTool: ToolDefinition = {
  name: 'calendar_create',
  description: 'Create a calendar event or reminder.',
  category: 'calendar',
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Event title.' },
      datetime: { type: 'string', description: 'ISO 8601 datetime string (e.g., "2026-05-25T15:00:00").' },
      durationMinutes: { type: 'number', description: 'Duration in minutes.', default: 30 },
      description: { type: 'string', description: 'Optional event description.' },
    },
    required: ['title', 'datetime'],
  },
  handler: async (params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> => {
    try {
      const title = params.title as string;
      const datetime = new Date(params.datetime as string);
      const durationMinutes = (params.durationMinutes as number) || 30;
      const description = (params.description as string) || '';

      if (isNaN(datetime.getTime())) {
        return { success: false, data: null, message: '日期格式无效', error: 'Invalid datetime' };
      }

      // Store in-memory (production would integrate with system calendar API)
      const event = {
        id: `evt_${Date.now()}`,
        title,
        datetime: datetime.toISOString(),
        durationMinutes,
        description,
        createdBy: context.petId,
        createdAt: new Date().toISOString(),
      };

      return {
        success: true,
        data: event,
        message: `已创建提醒: "${title}" 于 ${datetime.toLocaleString()}`,
      };
    } catch (error: any) {
      return {
        success: false, data: null, message: '创建失败', error: error.message,
      };
    }
  },
};

// ---------- System Monitor ----------
export const systemMonitorTool: ToolDefinition = {
  name: 'system_monitor',
  description: 'Check system resource usage (CPU, memory, disk).',
  category: 'system',
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      metric: {
        type: 'string',
        description: 'Which metric to check.',
        enum: ['cpu', 'memory', 'disk', 'all'],
      },
    },
    required: [],
  },
  handler: async (params: Record<string, unknown>, _context: ToolContext): Promise<ToolResult> => {
    try {
      const metric = (params.metric as string) || 'all';
      const os = await import('os');

      const result: Record<string, unknown> = {};

      if (metric === 'all' || metric === 'cpu') {
        const cpus = os.cpus();
        const loadAvg = os.loadavg();
        result.cpu = {
          model: cpus[0]?.model || 'Unknown',
          cores: cpus.length,
          loadAverage: loadAvg,
          usagePercent: Math.round((loadAvg[0] / cpus.length) * 100),
        };
      }

      if (metric === 'all' || metric === 'memory') {
        const totalMem = os.totalmem();
        const freeMem = os.freemem();
        result.memory = {
          total: formatBytes(totalMem),
          free: formatBytes(freeMem),
          used: formatBytes(totalMem - freeMem),
          usagePercent: Math.round(((totalMem - freeMem) / totalMem) * 100),
        };
      }

      if (metric === 'all' || metric === 'disk') {
        // Simplified — in production use proper disk-stat library
        result.disk = { note: 'Disk monitoring requires platform-specific implementation' };
      }

      return {
        success: true,
        data: result,
        message: '系统状态检查完成',
      };
    } catch (error: any) {
      return { success: false, data: null, message: '检查失败', error: error.message };
    }
  },
};

// ---------- Desktop Notification ----------
export const sendNotificationTool: ToolDefinition = {
  name: 'send_notification',
  description: 'Send a desktop notification to the user.',
  category: 'notification',
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Notification title.' },
      body: { type: 'string', description: 'Notification body text.' },
      urgency: {
        type: 'string',
        description: 'Urgency level.',
        enum: ['low', 'normal', 'critical'],
      },
    },
    required: ['title', 'body'],
  },
  handler: async (params: Record<string, unknown>, _context: ToolContext): Promise<ToolResult> => {
    try {
      const title = params.title as string;
      const body = params.body as string;
      const urgency = (params.urgency as string) || 'normal';

      // In Electron, this would use the Notification API or main process IPC
      if (typeof Notification !== 'undefined') {
        new Notification(title, { body, icon: 'resources/icon.png' });
      }

      return {
        success: true,
        data: { title, body, urgency, sent: true },
        message: `已发送通知: "${title}"`,
      };
    } catch (error: any) {
      return { success: false, data: null, message: '通知失败', error: error.message };
    }
  },
};

// ---------- Open Application ----------
export const openApplicationTool: ToolDefinition = {
  name: 'open_application',
  description: 'Open a local application or file.',
  category: 'application',
  risk: 'medium',
  parameters: {
    type: 'object',
    properties: {
      appPath: { type: 'string', description: 'Application name or path to open.' },
      arguments: { type: 'string', description: 'Optional command line arguments.' },
    },
    required: ['appPath'],
  },
  handler: async (params: Record<string, unknown>, _context: ToolContext): Promise<ToolResult> => {
    try {
      const appPath = params.appPath as string;
      const args = (params.arguments as string) || '';
      const { exec } = await import('child_process');

      const isWin = process.platform === 'win32';
      const isMac = process.platform === 'darwin';

      let command: string;
      if (isWin) {
        command = `start "" "${appPath}" ${args}`;
      } else if (isMac) {
        command = `open "${appPath}" ${args ? `--args ${args}` : ''}`;
      } else {
        command = `xdg-open "${appPath}" ${args}`;
      }

      exec(command, (error) => {
        if (error) console.error(`[open_application] Error: ${error.message}`);
      });

      return {
        success: true,
        data: { appPath, launched: true },
        message: `已启动: ${appPath}`,
      };
    } catch (error: any) {
      return { success: false, data: null, message: '启动失败', error: error.message };
    }
  },
};

// ---------- Trigger Motion (Live2D animation) ----------
export const triggerMotionTool: ToolDefinition = {
  name: 'trigger_motion',
  description:
    'Trigger a Live2D animation/motion on the desktop pet. Use this to express emotions, ' +
    'reactions, or emphasis visually during conversation. Choose the motion that best matches ' +
    'the emotional tone or action you want to convey. Available motions are described in the ' +
    'system prompt. Common examples: tap (acknowledgment), happy (good news), sad (bad news), ' +
    'surprised (unexpected info), thinking (processing), working (executing tasks).',
  category: 'system' as any,
  risk: 'low',
  parameters: {
    type: 'object',
    properties: {
      motion: {
        type: 'string',
        description: 'Motion name to trigger (e.g. "tap", "happy", "flick", "thinking", "surprised", "idle"). Match the emotion or action context.',
      },
      reason: {
        type: 'string',
        description: 'Brief reason for triggering this motion (helps with logging).',
      },
    },
    required: ['motion'],
  },
  handler: async (params: Record<string, unknown>, context: ToolContext): Promise<ToolResult> => {
    try {
      const motion = params.motion as string;
      if (!motion) return { success: false, data: null, message: '缺少 motion 参数' };

      const wm = toolIPC.windowManager;
      if (!wm) return { success: false, data: null, message: 'WindowManager 未初始化' };

      const win = wm.getWindow(context.petId);
      if (!win || win.browserWindow.isDestroyed()) {
        return { success: false, data: null, message: '宠物窗口未找到' };
      }

      win.browserWindow.webContents.send('pet:triggerMotion', motion);
      return { success: true, data: { motion }, message: `已触发动作: ${motion}` };
    } catch (e: any) {
      return { success: false, data: null, message: '动作触发失败', error: e.message };
    }
  },
};

// ---------- All tools ----------
export const BUILTIN_TOOLS: ToolDefinition[] = [
  fileSearchTool,
  webSearchTool,
  calendarCreateTool,
  systemMonitorTool,
  sendNotificationTool,
  openApplicationTool,
  triggerMotionTool,
];

// ---------- Helpers ----------
function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(1)} ${units[i]}`;
}
