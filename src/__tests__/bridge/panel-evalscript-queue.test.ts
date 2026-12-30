/**
 * CEP evalScript is single-flight. A JS timeout that starts a second native
 * call while the first callback is still outstanding wedges Premiere until
 * restart (GitHub issue 86).
 */

import { loadPanel } from '../helpers/panel.js';

describe('CEP evalScript single-flight', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not start a second evalScript until the first native callback runs, even after the waiter times out', () => {
    jest.useFakeTimers();
    const { bridge } = loadPanel();
    const evalCalls: Array<(result: string) => void> = [];

    bridge.csInterface = {
      getHostEnvironment: () => ({ appName: 'PPRO', appVersion: '26.0.0' }),
      evalScript: (_script: string, callback: (result: string) => void) => {
        evalCalls.push(callback);
      }
    };
    bridge.normalizeHostEnvironment = (value: unknown) => value;
    bridge.log = () => {};

    const waiterResults: string[] = [];
    bridge.executeExtendScript('return 1;', (err: Error | null) => {
      waiterResults.push(err ? err.message : 'ok');
    });

    expect(evalCalls).toHaveLength(1);

    bridge.executeExtendScript('return 2;', () => {});
    expect(evalCalls).toHaveLength(1);

    jest.advanceTimersByTime(45000);
    expect(waiterResults[0]).toMatch(/timed out after 45000ms/);
    expect(evalCalls).toHaveLength(1);

    evalCalls[0](JSON.stringify({ ok: true }));
    jest.advanceTimersByTime(0);

    expect(evalCalls).toHaveLength(2);
  });

  it('still prepends the prelude on the script handed to evalScript', () => {
    jest.useFakeTimers();
    const { bridge, handedToEvalScript } = loadPanel();
    bridge.log = () => {};
    bridge.executeExtendScript('return 1;', () => {});
    expect(handedToEvalScript()).toContain('function __mcpStringify');
    expect(handedToEvalScript().endsWith('return 1;')).toBe(true);
  });
});

describe('CEP panel auto-start', () => {
  it('starts the bridge when the panel initializes and a temp directory exists', () => {
    const { bridge } = loadPanel();
    const started: string[] = [];
    bridge.loadConfig = () => {};
    bridge.updateUI = () => {};
    bridge.startCommandPolling = () => {};
    bridge.checkForPackageUpdate = () => {};
    bridge.getTempDirectory = () => '/tmp/premiere-mcp-bridge';
    bridge.startBridge = function () { started.push('started'); };
    bridge.csInterface = { getHostEnvironment: () => ({ appName: 'PPRO', appVersion: '26.0.0' }) };
    bridge.log = () => {};
    bridge.init();
    expect(started).toEqual(['started']);
  });
});

describe('CEP panel heartbeat', () => {
  it('writes bridge-heartbeat.json so the server can fail fast when Premiere is not listening', () => {
    const { bridge, fs } = loadPanel();
    bridge.getTempDirectory = () => '/tmp/premiere-mcp-bridge';
    bridge.isConnected = true;

    bridge.writeHeartbeat();

    expect(fs.writeFileSync).toHaveBeenCalledWith(
      '/tmp/premiere-mcp-bridge/bridge-heartbeat.json',
      expect.stringMatching(/"started":true/),
    );
    expect(fs.writeFileSync).toHaveBeenCalledWith(
      '/tmp/premiere-mcp-bridge/bridge-heartbeat.json',
      expect.stringMatching(/"scriptOkAt":/),
    );
  });
});

describe('CEP panel heartbeat reports what is in flight', () => {
  const lastHeartbeat = (fs: { writeFileSync: jest.Mock }) =>
    JSON.parse(fs.writeFileSync.mock.calls[fs.writeFileSync.mock.calls.length - 1][1]);

  it('marks a pending ping, so the server can tell a modal dialog from a slow command', () => {
    const { bridge, fs } = loadPanel();
    const callbacks: Array<(result: string) => void> = [];
    bridge.getTempDirectory = () => '/tmp/premiere-mcp-bridge';
    bridge.isConnected = true;
    bridge.evalScriptBusy = false;
    bridge.csInterface = { evalScript: (_s: string, cb: (result: string) => void) => { callbacks.push(cb); } };

    bridge.pingHost();
    bridge.writeHeartbeat();
    const pending = lastHeartbeat(fs);
    expect(pending.evalKind).toBe('ping');
    expect(typeof pending.evalStartedAt).toBe('number');

    callbacks[0]('26.0.2');
    bridge.writeHeartbeat();
    expect(lastHeartbeat(fs)).toMatchObject({ evalKind: null, evalStartedAt: null });
  });

  it('marks a command with its id until the native callback returns', () => {
    jest.useFakeTimers();
    const { bridge, fs } = loadPanel();
    const callbacks: Array<(result: string) => void> = [];
    bridge.getTempDirectory = () => '/tmp/premiere-mcp-bridge';
    bridge.isConnected = true;
    bridge.csInterface = {
      getHostEnvironment: () => ({ appName: 'PPRO', appVersion: '26.0.0' }),
      evalScript: (_s: string, cb: (result: string) => void) => { callbacks.push(cb); },
    };

    bridge.executeExtendScript('return 1;', () => {}, undefined, 'cmd-42');
    bridge.writeHeartbeat();
    expect(lastHeartbeat(fs)).toMatchObject({ evalKind: 'command', evalCommandId: 'cmd-42' });

    callbacks[0]('1');
    bridge.writeHeartbeat();
    expect(lastHeartbeat(fs)).toMatchObject({ evalKind: null, evalCommandId: null });
  });
});
