import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { APP_CONFIG } from '../config/app-config';

export const apiPrefixInterceptor: HttpInterceptorFn = (req, next) => {
  const config = inject(APP_CONFIG);
  if (req.url.startsWith('http://') || req.url.startsWith('https://')) {
    return next(req);
  }
  const prefix = config.apiBaseUrl.replace(/\/$/, '');
  if (req.url === prefix || req.url.startsWith(`${prefix}/`)) {
    return next(req);
  }
  const path = req.url.startsWith('/') ? req.url : `/${req.url}`;
  return next(req.clone({ url: `${prefix}${path}` }));
};
