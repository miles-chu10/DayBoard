declare const __DAYBOARD_CHATGPT_PREVIEW__: boolean;

export const chatGPTPreviewBuild =
  typeof __DAYBOARD_CHATGPT_PREVIEW__ !== "undefined" && __DAYBOARD_CHATGPT_PREVIEW__;

export interface ChatGPTProfile {
  id: string;
  label: string;
  email?: string;
  connected: boolean;
  pending?: boolean;
}

export interface ChatGPTState {
  status: "disconnected" | "connecting" | "connected" | "reauth-required";
  sharing: boolean;
  /** Process-local revision for pending sends, independent of credentials and profile IDs. */
  sessionRevision?: number;
  canDisconnect?: boolean;
  activeProfileId?: string;
  profiles: ChatGPTProfile[];
  error?: string;
}
