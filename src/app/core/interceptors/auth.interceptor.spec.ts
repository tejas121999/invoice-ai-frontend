import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../auth/services/auth.service';
import { APP_CONFIG } from '../config/app-config';
import { apiPrefixInterceptor } from './api-prefix.interceptor';
import { authInterceptor } from './auth.interceptor';

describe('authInterceptor', () => {
  const auth = {
    getAccessToken: vi.fn((): string | null => null),
    logout: vi.fn(),
  };
  const config = { appName: 'Invoice AI', apiBaseUrl: 'http://localhost:8000/api' };

  beforeEach(() => {
    config.apiBaseUrl = 'http://localhost:8000/api';
    auth.getAccessToken.mockReset();
    auth.logout.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiPrefixInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: auth },
        { provide: APP_CONFIG, useValue: config },
      ],
    });
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('attaches the Bearer token after the API prefix interceptor processes a relative URL', () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(TestBed.inject(HttpClient).get('/invoices'));
    const request = TestBed.inject(HttpTestingController).expectOne('http://localhost:8000/api/invoices');

    expect(request.request.headers.get('Authorization')).toBe('Bearer jwt-token');
    request.flush({ items: [] });
    return response;
  });

  it('attaches the Bearer token to an absolute URL on the configured backend', () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(
      TestBed.inject(HttpClient).get('http://localhost:8000/api/invoices'),
    );
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/invoices',
    );

    expect(request.request.headers.get('Authorization')).toBe('Bearer jwt-token');
    request.flush({ items: [] });
    return response;
  });

  it('does not duplicate a same-origin production API prefix', () => {
    config.apiBaseUrl = '/api';
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(
      TestBed.inject(HttpClient).post('/api/auth/login', { email: 'user@example.com', password: 'secret123' }),
    );
    const request = TestBed.inject(HttpTestingController).expectOne('/api/auth/login');

    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ access_token: 'jwt-token', token_type: 'bearer', expires_in: 1800 });
    return response;
  });

  it('does not send the token to external URLs', () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(TestBed.inject(HttpClient).get('https://external.example/data'));
    const request = TestBed.inject(HttpTestingController).expectOne('https://external.example/data');

    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ ok: true });
    return response;
  });

  it('does not send the token to a deceptive API-prefix path', () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(
      TestBed.inject(HttpClient).get('http://localhost:8000/apix/invoices'),
    );
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/apix/invoices',
    );

    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ items: [] });
    return response;
  });

  it('does not attach a token or globally log out for a failed login request', async () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(
      TestBed.inject(HttpClient).post('/auth/login', { email: 'user@example.com', password: 'bad' }),
    );
    const request = TestBed.inject(HttpTestingController).expectOne('http://localhost:8000/api/auth/login');

    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ detail: 'Invalid credentials' }, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toBeDefined();
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it('clears authentication after a protected backend 401', async () => {
    auth.getAccessToken.mockReturnValue('jwt-token');
    const response = firstValueFrom(TestBed.inject(HttpClient).get('/invoices'));
    const request = TestBed.inject(HttpTestingController).expectOne('http://localhost:8000/api/invoices');

    request.flush({ detail: 'Expired token' }, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toBeDefined();
    expect(auth.logout).toHaveBeenCalledOnce();
  });

  it('clears storage and redirects to login after a protected backend 401', async () => {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    sessionStorage.setItem('invoice-ai-access-token', 'jwt-token');
    sessionStorage.setItem('invoice-ai-token-expires-at', String(Date.now() + 60_000));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiPrefixInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: APP_CONFIG, useValue: config },
      ],
    });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const response = firstValueFrom(TestBed.inject(HttpClient).get('/invoices'));
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/invoices',
    );

    request.flush({ detail: 'Expired token' }, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toBeDefined();
    expect(sessionStorage.getItem('invoice-ai-access-token')).toBeNull();
    expect(sessionStorage.getItem('invoice-ai-token-expires-at')).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });
});
