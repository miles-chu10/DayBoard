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
  activeProfileId?: string;
  profiles: ChatGPTProfile[];
  error?: string;
}
