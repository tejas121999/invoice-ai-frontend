import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthService } from '../../auth/services/auth.service';
import { APP_CONFIG } from '../config/app-config';

function isBackendRequest(url: string, apiBaseUrl: string): boolean {
  const base = apiBaseUrl.replace(/\/$/, '');
  if (base.startsWith('http://') || base.startsWith('https://')) {
    try {
      const requestUrl = new URL(url);
      const baseUrl = new URL(base);
      return (
        requestUrl.origin === baseUrl.origin &&
        (requestUrl.pathname === baseUrl.pathname || requestUrl.pathname.startsWith(`${baseUrl.pathname}/`))
      );
    } catch {
      return false;
    }
  }

  return url.startsWith(`${base}/`) || url === base;
}

function isLoginRequest(url: string, apiBaseUrl: string): boolean {
  const normalizedUrl = url.split(/[?#]/, 1)[0].replace(/\/$/, '');
  const normalizedLoginUrl = `${apiBaseUrl.replace(/\/$/, '')}/auth/login`;
  return normalizedUrl === normalizedLoginUrl;
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const config = inject(APP_CONFIG);

  if (!isBackendRequest(req.url, config.apiBaseUrl) || isLoginRequest(req.url, config.apiBaseUrl)) {
    return next(req);
  }

  const token = auth.getAccessToken();
  const authenticatedRequest = token
    ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
    : req;

  return next(authenticatedRequest).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401) {
        auth.logout();
      }
      return throwError(() => error);
    }),
  );
};
