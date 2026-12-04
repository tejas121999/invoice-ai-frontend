import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { APP_CONFIG, defaultAppConfig } from '../../../core/config/app-config';
import { InvoiceListRefreshService } from '../../../services/invoice-list-refresh.service';
import { InvoiceUploadPageComponent } from './invoice-upload-page.component';

describe('InvoiceUploadPageComponent', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [InvoiceUploadPageComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: APP_CONFIG, useValue: defaultAppConfig },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function setup(file: File) {
    const fixture = TestBed.createComponent(InvoiceUploadPageComponent);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input[type=file]');
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    return { fixture, button };
  }

  it.each([3311, 487])('displays the selected file size %i when the response omits metadata', (size) => {
    const file = new File([new Uint8Array(size)], 'invoice.pdf', { type: 'application/pdf' });
    const refresh = vi.spyOn(TestBed.inject(InvoiceListRefreshService), 'notifyListShouldRefresh');
    const { fixture, button } = setup(file);
    button.click();
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Uploading');
    const request = http.expectOne('/api/invoices/upload');
    expect(request.request.method).toBe('POST');
    expect((request.request.body as FormData).get('file')).toBe(file);
    request.flush({
      success: true, invoiceId: 83, fileName: 'stored.pdf', filePath: 'uploads/invoices/stored.pdf',
      uploadStatus: 'uploaded', processingStatus: 'Uploaded',
    });
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Uploaded successfully (uploaded).');
    expect(text).toContain(`${size} bytes`);
    expect(text).toContain('View history');
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('rejects unsupported files without sending a request', () => {
    const { fixture, button } = setup(new File(['{}'], 'data.json', { type: 'application/json' }));
    expect(button.disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Only PDF, PNG, or JPEG files are allowed.');
    http.expectNone('/api/invoices/upload');
  });

  it('shows an upload failure and allows retry without reporting success', () => {
    const { fixture, button } = setup(new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' }));
    button.click();
    http.expectOne('/api/invoices/upload').flush(
      { message: 'Upload rejected.' }, { status: 503, statusText: 'Service Unavailable' },
    );
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Upload rejected.');
    expect(fixture.nativeElement.textContent).not.toContain('Uploaded successfully');
    expect(button.disabled).toBe(false);
  });
});
