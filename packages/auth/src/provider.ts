export interface AuthUser {
  id: string;
  email: string;
  name?: string;
}

export interface AuthSession {
  id: string;
  user: AuthUser;
  expiresAt: number;
}

export interface AuthProvider {
  signupOpen(): Promise<boolean>;
  handle(request: Request, ip: string): Promise<Response>;
  getSession(request: Request): Promise<AuthSession | null>;
}
