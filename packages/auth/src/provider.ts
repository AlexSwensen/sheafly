export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthProvider {
  signupOpen(): Promise<boolean>;
  handle(request: Request, ip: string): Promise<Response>;
  getUser(request: Request): Promise<AuthUser | null>;
}
