import type {
  PremiereProClip,
  PremiereProProject,
  PremiereProProjectItem,
  PremiereProSequence,
} from './index.js';

export interface EnsureHostOptions {
  launchIfNeeded?: boolean;
  waitMs?: number;
}

export interface EnsureHostResult {
  ready: boolean;
  success: boolean;
  status: string;
  launched?: boolean;
  premiereRunning?: boolean;
  installPath?: string;
  error?: string;
  retry?: boolean;
  userActionRequired?: boolean;
  agentAction?: string;
  nextStep?: string;
  tool?: string;
}

/** The CEP panel heartbeat: what Premiere's scripting slot is doing right now. */
export interface BridgeActivity {
  t: number;
  started: boolean;
  scriptOkAt: number | null;
  /** When the evalScript now in flight started, or null when the slot is free. */
  evalStartedAt: number | null;
  /** 'ping' is the panel's own app.version probe; 'command' is a tool call. */
  evalKind: 'ping' | 'command' | null;
  evalCommandId: string | null;
}

export interface PremiereProTransport {
  getBridgeActivity?(): Promise<BridgeActivity | null>;
  executeUxp?(action: string, args: Record<string, unknown>, timeoutMs?: number): Promise<any>;
  executeScript(script: string, timeoutMs?: number, callerAuthored?: boolean): Promise<any>;
  ensureHost?(options?: EnsureHostOptions): Promise<EnsureHostResult>;
  createProject(name: string, location: string): Promise<PremiereProProject>;
  openProject(path: string): Promise<PremiereProProject>;
  saveProject(projectPath?: string): Promise<any>;
  importMedia(filePath: string, binName?: string): Promise<PremiereProProjectItem>;
  createSequence(name: string, presetPath: string): Promise<PremiereProSequence>;
  addToTimeline(sequenceId: string, projectItemId: string, trackIndex: number, time: number, linkAudio?: boolean, sourceInPoint?: number, sourceOutPoint?: number, insertMode?: string): Promise<PremiereProClip>;
  addToTimelineBatch(sequenceId: string, clips: Array<{ projectItemId: string; trackIndex: number; time: number; linkAudio?: boolean; sourceInPoint?: number; sourceOutPoint?: number }>): Promise<any>;
  renderSequence(sequenceId: string, outputPath: string, presetPath: string, options?: {
    sourceRange?: 'entire' | 'in_out' | 'work_area';
    removeOnCompletion?: boolean;
  }): Promise<{
    success: boolean;
    status?: string;
    queued?: boolean;
    queueStarted?: boolean;
    jobID?: string;
    outputPath?: string;
    presetPath?: string;
    sourceRange?: string;
    resolvedRange?: unknown;
    encoderRangeConstant?: string;
    warnings?: Array<{ code: string; message: string }>;
    error?: string;
  }>;
}
