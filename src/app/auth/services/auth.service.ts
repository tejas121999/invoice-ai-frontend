import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, tap } from 'rxjs';
import { APP_CONFIG } from '../../core/config/app-config';

interface LoginResponse {
  readonly access_token: string;
  readonly token_type: string;
  readonly expires_in: number;
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private static readonly accessTokenKey = 'invoice-ai-access-token';
  private static readonly expiresAtKey = 'invoice-ai-token-expires-at';
  private static readonly legacyAuthKey = 'invoice-ai-auth';

  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly config = inject(APP_CONFIG);
  private readonly _authenticated = signal(false);

  constructor() {
    this._authenticated.set(this.hasValidSession());
  }

  isAuthenticated(): boolean {
    const authenticated = this.hasValidSession();
    if (!authenticated && this._authenticated()) {
      this._authenticated.set(false);
    }
    return authenticated;
  }

  getAccessToken(): string | null {
    if (!isPlatformBrowser(this.platformId)) {
      return null;
    }

    const token = sessionStorage.getItem(AuthService.accessTokenKey);
    const expiresAt = Number(sessionStorage.getItem(AuthService.expiresAtKey));
    if (!token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      this.clearSession();
      return null;
    }

    return token;
  }

  login(email: string, password: string): Observable<LoginResponse> {
    const baseUrl = this.config.apiBaseUrl.replace(/\/$/, '');
    return this.http.post<LoginResponse>(`${baseUrl}/auth/login`, { email, password }).pipe(
      tap((response) => {
        if (
          !response.access_token ||
          !Number.isFinite(response.expires_in) ||
          response.expires_in <= 0
        ) {
          throw new Error('Invalid login response.');
        }
        this.storeSession(response.access_token, Date.now() + response.expires_in * 1000);
        this._authenticated.set(this.getAccessToken() !== null);
      }),
    );
  }

  logout(): void {
    this.clearSession();
    if (isPlatformBrowser(this.platformId) && this.router.url !== '/login') {
      void this.router.navigate(['/login']);
    }
  }

  private hasValidSession(): boolean {
    return this.getAccessToken() !== null;
  }

  private storeSession(token: string, expiresAt: number): void {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    sessionStorage.setItem(AuthService.accessTokenKey, token);
    sessionStorage.setItem(AuthService.expiresAtKey, String(expiresAt));
    sessionStorage.removeItem(AuthService.legacyAuthKey);
  }

  private clearSession(): void {
    this._authenticated.set(false);
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    sessionStorage.removeItem(AuthService.accessTokenKey);
    sessionStorage.removeItem(AuthService.expiresAtKey);
    sessionStorage.removeItem(AuthService.legacyAuthKey);
  }
}
