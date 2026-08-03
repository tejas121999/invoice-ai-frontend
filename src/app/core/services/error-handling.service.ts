import { HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class ErrorHandlingService {
  getErrorMessage(
    error: unknown,
    options?: { defaultMessage?: string; notFoundMessage?: string },
  ): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) {
        return 'Cannot reach the server. Check that the API is running.';
      }

      if (error.status === 404) {
        return options?.notFoundMessage ?? 'The requested resource was not found.';
      }

      const serverMessage = this.extractServerMessage(error.error);
      if (serverMessage) {
        return serverMessage;
      }

      if (typeof error.error === 'string' && error.error.trim()) {
        return error.error;
      }

      return options?.defaultMessage ?? `Request failed (${error.status}).`;
    }

    if (typeof error === 'string' && error.trim()) {
      return error;
    }

    return options?.defaultMessage ?? 'Something went wrong.';
  }

  private extractServerMessage(error: unknown): string | null {
    if (typeof error === 'string') {
      return error.trim() || null;
    }

    if (!error || typeof error !== 'object') {
      return null;
    }

    const obj = error as Record<string, unknown>;

    for (const key of ['detail', 'details', 'message', 'error']) {
      const msg = this.extractServerMessage(obj[key]);
      if (msg) {
        return msg;
      }
    }

    if (Array.isArray(obj['detail'])) {
      const parts = obj['detail']
        .map((item) => {
          if (typeof item === 'string') {
            return item;
          }
          if (item && typeof item === 'object') {
            const candidate = item as Record<string, unknown>;
            if (typeof candidate['msg'] === 'string') {
              return candidate['msg'];
            }
          }
          return '';
        })
        .filter((value): value is string => Boolean(value && value.trim()));

      if (parts.length) {
        return parts.join(' ');
      }
    }

    return null;
  }
}
