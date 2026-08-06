import { Component, inject, OnInit, signal } from '@angular/core';
import { catchError, finalize, map, of } from 'rxjs';
import { InvoiceApiService, InvoiceSummaryResponse } from '../../../services/invoice-api.service';

interface DashboardWidget {
  title: string;
  value: string;
  hint: string;
}

@Component({
  selector: 'app-dashboard-page',
  standalone: true,
  templateUrl: './dashboard-page.component.html',
  styleUrl: './dashboard-page.component.css',
})
export class DashboardPageComponent implements OnInit {
  private readonly invoiceApi = inject(InvoiceApiService);

  protected readonly widgets = signal<DashboardWidget[]>([
    { title: 'Total invoices', value: '—', hint: 'Loading…' },
    { title: 'Uploaded', value: '—', hint: 'Loading…' },
    { title: 'Processing', value: '—', hint: 'Loading…' },
  ]);

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);

  ngOnInit(): void {
    this.loadSummary();
  }

  private loadSummary(): void {
    this.loading.set(true);
    this.loadError.set(null);

    this.invoiceApi
      .getInvoiceSummary()
      .pipe(
        map((summary) => this.buildWidgets(summary)),
        catchError((err: unknown) => {
          this.loadError.set(this.errorMessage(err));
          return of([
            { title: 'Total invoices', value: '—', hint: 'Unable to load' },
            { title: 'Uploaded', value: '—', hint: 'Unable to load' },
            { title: 'Processing', value: '—', hint: 'Unable to load' },
          ]);
        }),
        finalize(() => this.loading.set(false)),
      )
      .subscribe((items) => this.widgets.set(items));
  }

  private buildWidgets(summary: InvoiceSummaryResponse): DashboardWidget[] {
    return [
      {
        title: 'Total invoices',
        value: String(summary.totalInvoices),
        hint: `${summary.uploaded} uploaded`,
      },
      {
        title: 'Processing',
        value: String(summary.processing),
        hint: `${summary.processed} processed • ${summary.reviewed} reviewed`,
      },
      {
        title: 'Failed',
        value: String(summary.failed),
        hint: `${summary.reviewed} reviewed`,
      },
    ];
  }

  private errorMessage(err: unknown): string {
    if (err instanceof Error) {
      return err.message;
    }
    return 'Unable to load dashboard metrics.';
  }
}
