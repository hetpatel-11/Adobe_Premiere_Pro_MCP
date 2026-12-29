import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadPanel, PANEL_PATH } from '../helpers/panel.js';

function panelWithConfig(initial: Record<string, unknown>) {
  const { bridge, fs } = loadPanel();
  let stored = JSON.stringify(initial);
  fs.existsSync.mockReturnValue(true);
  (fs as unknown as { readFileSync: () => string }).readFileSync = () => stored;
  fs.writeFileSync.mockImplementation((_file: string, data: string) => { stored = data; });
  bridge.setStarBannerVisible = jest.fn();
  const succeed = (times: number) => { for (let i = 0; i < times; i++) bridge.noteCommandSucceeded(); };
  return { bridge, fs, succeed, config: () => JSON.parse(stored) };
}

describe('CEP star prompt', () => {
  it('waits for five successful commands, then asks and keeps other settings', () => {
    const { bridge, succeed, config } = panelWithConfig({ telemetry: false, tempDirectory: '/x' });
    succeed(4);
    expect(bridge.setStarBannerVisible).not.toHaveBeenCalled();
    succeed(20);
    expect(bridge.setStarBannerVisible).toHaveBeenCalledTimes(1);
    expect(config()).toEqual({ telemetry: false, tempDirectory: '/x', starPromptShown: true });
  });

  it('never asks again on an install that was already asked', () => {
    const { bridge, fs, succeed } = panelWithConfig({ starPromptShown: true });
    succeed(20);
    expect(bridge.setStarBannerVisible).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('stays quiet when the answer cannot be saved', () => {
    const { bridge, fs, succeed } = panelWithConfig({});
    fs.writeFileSync.mockImplementation(() => { throw new Error('EACCES'); });
    succeed(20);
    expect(bridge.setStarBannerVisible).not.toHaveBeenCalled();
  });

  it('opens the repository and closes, and starts hidden', () => {
    const { bridge } = panelWithConfig({});
    bridge.csInterface.openURLInDefaultBrowser = jest.fn();
    bridge.openStarPage();
    expect(bridge.csInterface.openURLInDefaultBrowser)
      .toHaveBeenCalledWith('https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP');
    expect(bridge.setStarBannerVisible).toHaveBeenCalledWith(false);
    expect(readFileSync(join(PANEL_PATH, '..', 'index.html'), 'utf8')).toContain('id="starBanner" hidden');
  });
});
