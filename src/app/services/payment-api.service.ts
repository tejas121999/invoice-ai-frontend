import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { APP_CONFIG } from '../core/config/app-config';

export type DecimalValue = string | number;

export interface RecordedPayment {
  readonly id: number;
  readonly invoiceId: number;
  readonly amount: DecimalValue;
  readonly currency: string;
  readonly paymentDate: string | null;
  readonly paymentReference: string | null;
  readonly createdBy: number;
  readonly voidedAt: string | null;
  readonly voidedBy: number | null;
  readonly voidReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Payment extends RecordedPayment {
  readonly idempotencyKey: string;
}

export interface PaymentAllocation {
  readonly id: number;
  readonly paymentId: number;
  readonly invoiceId: number;
  readonly allocatedAmount: DecimalValue;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreatePaymentPayload {
  readonly amount: string;
  readonly currency: string;
  readonly payment_date: string;
  readonly idempotency_key: string;
  readonly payment_reference?: string;
  readonly confirm_overpayment: boolean;
}

export interface DuplicateWarning {
  readonly payment_id: number;
  readonly reason: 'EXACT_PAYMENT_REFERENCE' | 'EXACT_AMOUNT_CURRENCY_DATE';
  readonly message: string;
}

export interface PaymentOperationSummary {
  readonly invoice_total: DecimalValue;
  readonly existing_active_paid_amount: DecimalValue;
  readonly proposed_payment_amount: DecimalValue;
  readonly projected_total_paid_amount: DecimalValue;
  readonly projected_overpaid_amount: DecimalValue;
}

export interface OverpaymentWarning extends PaymentOperationSummary {
  readonly code: 'OVERPAYMENT_CONFIRMATION_REQUIRED';
  readonly message: string;
}

export interface OverpaymentDetail extends OverpaymentWarning {
  readonly duplicate_warnings: DuplicateWarning[];
}

export interface CreatePaymentResponse {
  readonly payment: RecordedPayment;
  readonly allocation: PaymentAllocation;
  readonly duplicate_warnings: DuplicateWarning[];
  readonly overpayment_warning: OverpaymentWarning | null;
  readonly invoice_summary: PaymentOperationSummary;
}

export interface DuplicatePaymentFeatures {
  readonly vendorSimilarity: number;
  readonly invoiceNumberSimilarity: number;
  readonly exactAmountMatch: boolean;
  readonly amountDifference: DecimalValue | null;
  readonly amountSimilarity: number | null;
  readonly dateDifferenceDays: number | null;
  readonly currencyMatch: boolean;
  readonly paymentTermsSimilarity: number | null;
  readonly paidAmountMatch: boolean | null;
  readonly paidAmountSimilarity: number | null;
  readonly paymentReferenceSimilarity: number | null;
  readonly samePaymentRun: boolean | null;
  readonly partialPaymentRatio: number | null;
}

export interface PredictionModelResult {
  readonly model_name: string;
  readonly predicted_class: number | string;
  readonly label: string;
  readonly class_probability_estimates: Record<string, number>;
  readonly probability_warning: string;
  readonly model_metadata: {
    readonly artifact_name: string;
    readonly feature_count: number;
    readonly feature_names: string[];
    readonly feature_contract_valid: boolean;
    readonly classes: (number | string)[];
  };
}

export interface DuplicatePrediction {
  readonly first_allocation_id: number;
  readonly second_allocation_id: number;
  readonly features: DuplicatePaymentFeatures;
  readonly missing_feature_inputs: Record<string, string[]>;
  readonly logistic_regression: PredictionModelResult;
  readonly random_forest: PredictionModelResult;
}

export interface DuplicateCheckPayment {
  readonly payment_id: number;
  readonly allocation_id: number;
  readonly invoice_id: number;
  readonly invoice_number: string | null;
  readonly vendor_name: string | null;
  readonly amount: DecimalValue;
  readonly currency: string;
  readonly payment_date: string;
}

export interface DuplicateCheckModelResult {
  readonly predicted_class: number | string;
  readonly label: string;
  readonly class_probability_estimates: Record<string, number>;
}

export interface DuplicateCheckPair {
  readonly first: DuplicateCheckPayment;
  readonly second: DuplicateCheckPayment;
  readonly logistic_regression: DuplicateCheckModelResult;
  readonly random_forest: DuplicateCheckModelResult;
  readonly missing_feature_inputs: Record<string, string[]>;
}

export interface DuplicateCheckResponse {
  readonly evaluated_at: string;
  readonly complete: boolean;
  readonly eligible_payments: number;
  readonly evaluated_payment_pairs: number;
  readonly potential_duplicate_pairs: number;
  readonly probability_warning: string;
  readonly pairs: DuplicateCheckPair[];
}

@Injectable({ providedIn: 'root' })
export class PaymentApiService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(APP_CONFIG);

  private endpoint(path: string): string {
    return `${this.config.apiBaseUrl.replace(/\/$/, '')}${path}`;
  }

  getPaymentById(paymentId: number): Observable<Payment> {
    return this.http.get<Payment>(this.endpoint(`/payments/${paymentId}`));
  }

  getInvoicePayments(invoiceId: number | string): Observable<Payment[]> {
    return this.http.get<Payment[]>(
      this.endpoint(`/invoices/${encodeURIComponent(String(invoiceId))}/payments`),
    );
  }

  createPayment(invoiceId: number | string, payload: CreatePaymentPayload): Observable<CreatePaymentResponse> {
    return this.http.post<CreatePaymentResponse>(
      this.endpoint(`/invoices/${encodeURIComponent(String(invoiceId))}/payments`), payload,
    );
  }

  voidPayment(paymentId: number, reason: string): Observable<Payment> {
    return this.http.post<Payment>(this.endpoint(`/payments/${paymentId}/void`), { reason });
  }

  predictDuplicate(firstAllocationId: number, secondAllocationId: number): Observable<DuplicatePrediction> {
    return this.http.post<DuplicatePrediction>(this.endpoint('/predictions/duplicate-payment'), {
      first_allocation_id: firstAllocationId,
      second_allocation_id: secondAllocationId,
    });
  }

  runDuplicateCheck(): Observable<DuplicateCheckResponse> {
    return this.http.post<DuplicateCheckResponse>(
      this.endpoint('/predictions/duplicate-payment/check'),
      null,
    );
  }
}
