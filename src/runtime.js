import { loadConfig } from './config.js';
import { Companion } from './engine.js';
import { OpenAICompatible } from './llm.js';
import { startServer } from './server.js';
import { createQQSettings, loadScheduleRoutes } from './qq-settings.js';
import { ImageGeneration } from './image-generation.js';
import { VoiceSettings } from './voice.js';

export async function startRuntime(path) {
  const config = await loadConfig(path);
  const engine = await new Companion(config, new OpenAICompatible(config.llm)).start();
  let qq;
  try {
    engine.images = await ImageGeneration.open(config.dataDir);
    engine.voice = await VoiceSettings.open(config.dataDir);
    qq = createQQSettings(config, engine, undefined, undefined, await loadScheduleRoutes(config.dataDir));
    const server = await startServer(config, engine, qq);
    return {engine, server, qq, async close() { await Promise.all([qq.close(), engine.stop(), server.close()]); }};
  } catch (e) { await Promise.all([qq?.close(), engine.stop()]); throw e; }
}
