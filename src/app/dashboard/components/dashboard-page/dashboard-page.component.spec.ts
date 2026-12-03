import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { InvoiceApiService } from '../../../services/invoice-api.service';
import {
  DuplicateCheckResponse,
  PaymentApiService,
} from '../../../services/payment-api.service';
import { DashboardPageComponent } from './dashboard-page.component';

const invoiceSummary = {
  totalInvoices: 12,
  uploaded: 3,
  processing: 2,
  processed: 4,
  reviewed: 2,
  failed: 1,
};

const result: DuplicateCheckResponse = {
  evaluated_at: '2026-12-03T10:00:00Z',
  complete: true,
  eligible_payments: 3,
  evaluated_payment_pairs: 3,
  potential_duplicate_pairs: 1,
  probability_warning: 'Preliminary estimates; investigate results.',
  pairs: [{
    first: {
      payment_id: 11,
      allocation_id: 101,
      invoice_id: 21,
      invoice_number: 'INV-21',
      vendor_name: 'Acme',
      amount: '125.50',
      currency: 'USD',
      payment_date: '2026-11-28',
    },
    second: {
      payment_id: 12,
      allocation_id: 102,
      invoice_id: 22,
      invoice_number: null,
      vendor_name: null,
      amount: '125.50',
      currency: 'USD',
      payment_date: '2026-11-29',
    },
    logistic_regression: {
      predicted_class: 1,
      label: 'Duplicate',
      class_probability_estimates: { '0': 0.25, '1': 0.75 },
    },
    random_forest: {
      predicted_class: 0,
      label: 'Not Duplicate',
      class_probability_estimates: { '1': 0.9, '0': 0.1 },
    },
    missing_feature_inputs: { samePaymentRun: ['paymentRunId'] },
  }],
};

describe('DashboardPageComponent duplicate risk section', () => {
  let fixture: ComponentFixture<DashboardPageComponent>;
  let invoiceApi: { getInvoiceSummary: ReturnType<typeof vi.fn> };
  let paymentApi: { runDuplicateCheck: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    invoiceApi = { getInvoiceSummary: vi.fn(() => of(invoiceSummary)) };
    paymentApi = { runDuplicateCheck: vi.fn(() => of(result)) };
    TestBed.configureTestingModule({
      imports: [DashboardPageComponent],
      providers: [
        { provide: InvoiceApiService, useValue: invoiceApi },
        { provide: PaymentApiService, useValue: paymentApi },
      ],
    });
    fixture = TestBed.createComponent(DashboardPageComponent);
    fixture.detectChanges();
  });

  function runCheck(): void {
    const button: HTMLButtonElement = fixture.nativeElement.querySelector(
      'button',
    );
    button.click();
    fixture.detectChanges();
  }

  it('preserves invoice dashboard data and does not evaluate automatically', () => {
    expect(invoiceApi.getInvoiceSummary).toHaveBeenCalledOnce();
    expect(paymentApi.runDuplicateCheck).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Total invoices');
    expect(fixture.nativeElement.textContent).toContain('12');
    expect(fixture.nativeElement.textContent).toContain('Run Duplicate Check');
    expect(fixture.nativeElement.textContent).toContain(
      'Run a duplicate check to evaluate currently eligible payments.',
    );
  });

  it('calls the on-demand check once and disables the button while running', () => {
    const pending = new Subject<DuplicateCheckResponse>();
    paymentApi.runDuplicateCheck.mockReturnValue(pending);
    runCheck();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    expect(paymentApi.runDuplicateCheck).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    button.click();
    expect(paymentApi.runDuplicateCheck).toHaveBeenCalledOnce();
    pending.next(result);
    pending.complete();
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
  });

  it('shows response counts and independently rendered model results and details', () => {
    runCheck();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Eligible payments');
    expect(text).toContain('Evaluated payment pairs');
    expect(text).toContain('Potential duplicate pairs');
    expect(text).toContain('3');
    expect(text).toContain('Payment #11 / #12');
    expect(text).toContain('Duplicate');
    expect(text).toContain('Not Duplicate');
    expect(text).toContain('Preliminary estimates; investigate results.');
    const details: HTMLDetailsElement = fixture.nativeElement.querySelector('details');
    details.open = true;
    fixture.detectChanges();
    const expanded: string = fixture.nativeElement.textContent;
    expect(expanded).toContain('Allocation #101');
    expect(expanded).toContain('Invoice #22 — Not available');
    expect(expanded).toContain('Vendor: Not available');
    expect(expanded).toContain('125.50 USD');
    expect(expanded).toContain('2026-11-29');
    expect(expanded).toContain('duplicate estimate 75%');
    expect(expanded).toContain('duplicate estimate 90%');
    expect(expanded).toContain('samePaymentRun: paymentRunId');
  });

  it('shows counts but no table when no potential pairs are returned', () => {
    paymentApi.runDuplicateCheck.mockReturnValue(of({
      ...result,
      potential_duplicate_pairs: 0,
      pairs: [],
    }));
    runCheck();
    expect(fixture.nativeElement.textContent).toContain(
      'No potential duplicate pairs detected in this evaluation.',
    );
    expect(fixture.nativeElement.querySelector('table')).toBeNull();
  });

  it('explains that at least two eligible payments are needed', () => {
    paymentApi.runDuplicateCheck.mockReturnValue(of({
      ...result,
      eligible_payments: 1,
      evaluated_payment_pairs: 0,
      potential_duplicate_pairs: 0,
      pairs: [],
    }));
    runCheck();
    expect(fixture.nativeElement.textContent).toContain(
      'At least two eligible payments are needed for comparison.',
    );
  });

  it('identifies incomplete API results as partial', () => {
    paymentApi.runDuplicateCheck.mockReturnValue(of({
      ...result,
      complete: false,
    }));
    runCheck();
    expect(fixture.nativeElement.textContent).toContain('Incomplete evaluation');
    expect(fixture.nativeElement.textContent).toContain(
      'Treat its counts and results as partial',
    );
  });

  it.each([
    ['DUPLICATE_CHECK_LIMIT_EXCEEDED', 'This duplicate check is too large to run at once.'],
    ['DUPLICATE_CHECK_CANDIDATE_SCAN_LIMIT_EXCEEDED', 'The candidate list is too large to scan safely.'],
    ['DUPLICATE_CHECK_INCONSISTENT_ALLOCATIONS', 'A payment has inconsistent allocation records.'],
  ])('shows a friendly message for %s without successful counts', (code, message) => {
    paymentApi.runDuplicateCheck.mockReturnValue(throwError(() => new HttpErrorResponse({
      status: code === 'DUPLICATE_CHECK_INCONSISTENT_ALLOCATIONS' ? 409 : 422,
      error: { detail: { code, minimum_eligible_payments: 46 } },
    })));
    runCheck();
    expect(fixture.nativeElement.textContent).toContain(message);
    expect(fixture.nativeElement.textContent).not.toContain('Eligible payments');
    expect(fixture.nativeElement.textContent).not.toContain('46');
  });

  it('clears stale success data and displays a server failure', () => {
    runCheck();
    expect(fixture.nativeElement.textContent).toContain('Payment #11 / #12');
    paymentApi.runDuplicateCheck.mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 503,
      error: { detail: 'Model unavailable' },
    })));
    runCheck();
    expect(fixture.nativeElement.textContent).toContain(
      'The duplicate check could not be completed because of a server or model error.',
    );
    expect(fixture.nativeElement.textContent).not.toContain('Payment #11 / #12');
    expect(fixture.nativeElement.textContent).not.toContain('Eligible payments');
  });

  it('does not derive labels from probabilities and handles absent duplicate class keys', () => {
    paymentApi.runDuplicateCheck.mockReturnValue(of({
      ...result,
      pairs: [{
        ...result.pairs[0],
        logistic_regression: {
          predicted_class: 0,
          label: 'Duplicate',
          class_probability_estimates: { '0': 0.2, '0.5': 0.8 },
        },
      }],
    }));
    runCheck();
    const details: HTMLDetailsElement = fixture.nativeElement.querySelector('details');
    details.open = true;
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Logistic Regression: Duplicate');
    expect(text).toContain('duplicate estimate Not available');
  });
});
