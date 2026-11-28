import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import { APP_CONFIG } from '../../core/config/app-config';
import { AuthService } from './auth.service';

const accessTokenKey = 'invoice-ai-access-token';
const expiresAtKey = 'invoice-ai-token-expires-at';

function configure(platformId: unknown = 'browser'): void {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: APP_CONFIG, useValue: { appName: 'Invoice AI', apiBaseUrl: 'http://localhost:8000/api' } },
      { provide: PLATFORM_ID, useValue: platformId },
    ],
  });
}

describe('AuthService', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    sessionStorage.clear();
    TestBed.inject(HttpTestingController).verify();
  });

  it('logs in, stores the JWT and expiration, and authenticates the session', async () => {
    configure();
    const auth = TestBed.inject(AuthService);
    const http = TestBed.inject(HttpTestingController);
    const before = Date.now();

    const login = firstValueFrom(auth.login('user@example.com', 'secret123'));
    const request = http.expectOne('http://localhost:8000/api/auth/login');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ email: 'user@example.com', password: 'secret123' });
    request.flush({ access_token: 'jwt-token', token_type: 'bearer', expires_in: 1800 });
    await login;

    expect(sessionStorage.getItem(accessTokenKey)).toBe('jwt-token');
    expect(Number(sessionStorage.getItem(expiresAtKey))).toBeGreaterThanOrEqual(before + 1800 * 1000);
    expect(auth.getAccessToken()).toBe('jwt-token');
    expect(auth.isAuthenticated()).toBe(true);
  });

  it('does not store authentication after an invalid login', async () => {
    configure();
    const auth = TestBed.inject(AuthService);
    const http = TestBed.inject(HttpTestingController);

    const login = firstValueFrom(auth.login('user@example.com', 'wrong-password'));
    http.expectOne('http://localhost:8000/api/auth/login').flush(
      { detail: 'Invalid credentials' },
      { status: 401, statusText: 'Unauthorized' },
    );

    await expect(login).rejects.toBeDefined();
    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();
    expect(auth.isAuthenticated()).toBe(false);
  });

  it('rejects a malformed successful login response without storing a session', async () => {
    configure();
    const auth = TestBed.inject(AuthService);
    const http = TestBed.inject(HttpTestingController);

    const login = firstValueFrom(auth.login('user@example.com', 'secret123'));
    http.expectOne('http://localhost:8000/api/auth/login').flush({
      access_token: '',
      token_type: 'bearer',
      expires_in: Number.NaN,
    });

    await expect(login).rejects.toBeDefined();
    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();
    expect(sessionStorage.getItem(expiresAtKey)).toBeNull();
    expect(auth.isAuthenticated()).toBe(false);
  });

  it('rejects and clears an expired token', () => {
    sessionStorage.setItem(accessTokenKey, 'expired-token');
    sessionStorage.setItem(expiresAtKey, String(Date.now() - 1));
    configure();
    const auth = TestBed.inject(AuthService);

    expect(auth.isAuthenticated()).toBe(false);
    expect(auth.getAccessToken()).toBeNull();
    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();
    expect(sessionStorage.getItem(expiresAtKey)).toBeNull();
  });

  it('rejects a token with a malformed or missing expiration timestamp', () => {
    configure();
    const auth = TestBed.inject(AuthService);

    sessionStorage.setItem(accessTokenKey, 'jwt-token');
    sessionStorage.setItem(expiresAtKey, 'not-a-timestamp');
    expect(auth.isAuthenticated()).toBe(false);
    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();

    sessionStorage.setItem(accessTokenKey, 'jwt-token');
    sessionStorage.removeItem(expiresAtKey);
    expect(auth.isAuthenticated()).toBe(false);
    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();
  });

  it('never accepts the old simulated authentication flag', () => {
    sessionStorage.setItem('invoice-ai-auth', '1');
    configure();
    const auth = TestBed.inject(AuthService);

    expect(auth.isAuthenticated()).toBe(false);
    expect(sessionStorage.getItem('invoice-ai-auth')).toBeNull();
  });

  it('clears the JWT and expiration and redirects on logout', () => {
    configure();
    sessionStorage.setItem(accessTokenKey, 'jwt-token');
    sessionStorage.setItem(expiresAtKey, String(Date.now() + 60_000));
    const auth = TestBed.inject(AuthService);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    auth.logout();

    expect(sessionStorage.getItem(accessTokenKey)).toBeNull();
    expect(sessionStorage.getItem(expiresAtKey)).toBeNull();
    expect(auth.isAuthenticated()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('does not access browser storage during SSR', () => {
    configure('server');
    sessionStorage.setItem(accessTokenKey, 'browser-token');
    sessionStorage.setItem(expiresAtKey, String(Date.now() + 60_000));

    const auth = TestBed.inject(AuthService);

    expect(auth.getAccessToken()).toBeNull();
    expect(auth.isAuthenticated()).toBe(false);
    expect(sessionStorage.getItem(accessTokenKey)).toBe('browser-token');
  });
});
