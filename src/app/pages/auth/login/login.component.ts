import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { matchesControl, nonBlank } from '../../../shared/validation/validators';
import { FieldErrorComponent } from '../../../shared/validation/field-error.component';
import { CommonModule } from '@angular/common';
import { Component, ElementRef, ViewChild, inject } from '@angular/core';
import { ConfirmationResult } from 'firebase/auth';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { AuthService } from '../../../core/services/auth.service';
import { AuctionService } from '../../../core/services/auction.service';
import { PublicHeaderComponent } from '../../../shared/public-header/public-header.component';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [FieldErrorComponent, CommonModule, ReactiveFormsModule, RouterLink, PublicHeaderComponent],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss'
})
export class LoginComponent {
  @ViewChild('recaptchaContainer') recaptchaContainer?: ElementRef<HTMLElement>;
  private fb = inject(FormBuilder);
  private authService = inject(AuthService);
  private auctionService = inject(AuctionService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);

  loading = false;
  errorMessage = '';
  successMessage = '';
  isRegistering = false;
  isResettingPassword = false;
  phoneMode = false;
  otpSent = false;
  showPassword = false;
  private phoneConfirmation: ConfirmationResult | null = null;

  form = this.fb.group({
    displayName: [''],
    email: ['', [Validators.required, Validators.email]],
    password: ['', [Validators.required, Validators.minLength(6)]],
    confirmPassword: [''],
    phone: [''],
    otp: ['']
  });

  constructor() {
    this.password.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.confirmPassword.updateValueAndValidity({ emitEvent: false });
    });
  }

  ngOnInit(): void {
    this.setRegisterMode(this.route.snapshot.queryParamMap.get('register') === 'true');
  }

  get displayName() {
    return this.form.controls.displayName;
  }

  get email() {
    return this.form.controls.email;
  }

  get password() {
    return this.form.controls.password;
  }

  get confirmPassword() {
    return this.form.controls.confirmPassword;
  }

  get phone() { return this.form.controls.phone; }
  get otp() { return this.form.controls.otp; }

  togglePasswordVisibility(): void {
    this.showPassword = !this.showPassword;
  }

  setRegisterMode(isRegistering: boolean): void {
    this.isResettingPassword = false;
    this.isRegistering = isRegistering;
    this.errorMessage = '';
    this.successMessage = '';

    this.displayName.setValidators(isRegistering ? [Validators.required, nonBlank, Validators.minLength(2)] : []);
    this.confirmPassword.setValidators(isRegistering ? [Validators.required, matchesControl(this.password)] : []);
    this.displayName.updateValueAndValidity();
    this.confirmPassword.updateValueAndValidity();
  }

  setForgotPasswordMode(isResetting: boolean): void {
    this.isResettingPassword = isResetting;
    this.isRegistering = false;
    this.phoneMode = false;
    this.errorMessage = '';
    this.successMessage = '';
    this.password.setValidators(isResetting ? [] : [Validators.required, Validators.minLength(6)]);
    this.password.updateValueAndValidity();
  }

  async sendPasswordReset(): Promise<void> {
    if (this.loading) return;
    this.email.markAsTouched();
    if (this.email.invalid) return;

    this.loading = true;
    this.errorMessage = '';
    this.successMessage = '';
    try {
      await this.authService.sendPasswordReset(this.email.value || '');
      this.successMessage = 'If an account exists for this email, a password reset link has been sent.';
    } catch (error: unknown) {
      this.errorMessage = this.getLoginErrorMessage(this.getErrorCode(error), this.getErrorMessage(error));
    } finally {
      this.loading = false;
    }
  }

  setPhoneMode(phoneMode: boolean): void {
    this.phoneMode = phoneMode;
    this.otpSent = false;
    this.phoneConfirmation = null;
    this.errorMessage = '';
    this.successMessage = '';
    this.phone.setValidators(phoneMode ? [Validators.required, Validators.pattern(/^[6-9]\d{9}$/)] : []);
    this.otp.setValidators([]);
    this.phone.updateValueAndValidity();
    this.otp.updateValueAndValidity();
  }

  async loginWithGoogle(): Promise<void> {
    await this.completeProviderLogin(() => this.authService.loginWithGoogle());
  }

  async sendOtp(): Promise<void> {
    if (this.phone.invalid || !this.recaptchaContainer) {
      this.phone.markAsTouched();
      return;
    }

    this.loading = true;
    this.errorMessage = '';
    try {
      this.phoneConfirmation = await this.authService.sendPhoneOtp(`+91${this.phone.value || ''}`, this.recaptchaContainer.nativeElement);
      this.otpSent = true;
      this.otp.setValidators([Validators.required, Validators.pattern(/^\d{6}$/)]);
      this.otp.updateValueAndValidity();
      this.successMessage = 'OTP sent to your phone number.';
    } catch (error: unknown) {
      this.errorMessage = this.getLoginErrorMessage(this.getErrorCode(error), this.getErrorMessage(error));
    } finally {
      this.loading = false;
    }
  }

  keepPhoneDigits(): void {
    const digits = (this.phone.value || '').replace(/\D/g, '').slice(0, 10);
    if (digits !== this.phone.value) {
      this.phone.setValue(digits, { emitEvent: false });
    }
  }

  async verifyOtp(): Promise<void> {
    if (!this.phoneConfirmation || this.otp.invalid) {
      this.otp.markAsTouched();
      return;
    }

    await this.completeProviderLogin(() => this.authService.loginWithPhoneOtp(this.phoneConfirmation!, this.otp.value || ''));
  }

  async login(): Promise<void> {
    if (this.loading) return;
    if (this.phoneMode) {
      await (this.otpSent ? this.verifyOtp() : this.sendOtp());
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }

    this.loading = true;
    this.errorMessage = '';

    try {
      if (this.isRegistering) {
        if (this.password.value !== this.confirmPassword.value) {
          this.confirmPassword.setErrors({ mismatch: true });
          this.confirmPassword.markAsTouched();
          this.loading = false;
          return;
        }

        await this.authService.register(
          this.form.value.email || '',
          this.form.value.password || '',
          this.form.value.displayName || ''
        );

        await this.authService.logout();
        this.setRegisterMode(false);
        this.form.reset();
        this.successMessage = 'Registration successful. Please login with your new account.';
      } else {
        await this.authService.login(
          this.form.value.email || '',
          this.form.value.password || ''
        );

        await this.navigateAfterLogin();
      }
    } catch (error: unknown) {
      this.errorMessage = this.getLoginErrorMessage(this.getErrorCode(error), this.getErrorMessage(error));
    }

    this.loading = false;
  }

  private getLoginErrorMessage(code?: string, fallback = 'Unable to login.'): string {
    switch (code) {
      case 'auth/invalid-email':
        return 'Please enter a valid email address.';
      case 'auth/user-not-found':
        return 'If an account exists for this email, a password reset link will be sent.';
      case 'auth/missing-email':
        return 'Please enter your email address.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
        return 'Invalid email or password.';
      case 'auth/too-many-requests':
        return 'Too many failed attempts. Please try again later.';
      case 'auth/network-request-failed':
        return 'Network error. Please check your connection.';
      case 'auth/operation-not-allowed':
        return 'Phone OTP login is not enabled yet. Please enable Phone as a sign-in provider in Firebase Authentication.';
      case 'auth/popup-closed-by-user':
        return 'Sign-in was cancelled.';
      case 'auth/account-exists-with-different-credential':
        return 'This email is already registered with a different sign-in method.';
      case 'auth/invalid-phone-number':
        return 'Enter a valid 10-digit Indian mobile number.';
      case 'auth/invalid-verification-code':
        return 'The OTP is invalid or has expired.';
      case 'auth/email-already-in-use':
        return 'An account already exists for this email address.';
      case 'auth/weak-password':
        return 'Password must be at least 6 characters.';
      default:
        return fallback || 'Unable to login.';
    }
  }

  private getErrorCode(error: unknown): string | undefined {
    return typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : undefined;
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Unable to login.';
  }

  private async completeProviderLogin(login: () => Promise<unknown>): Promise<void> {
    this.loading = true;
    this.errorMessage = '';
    try {
      await login();
      await this.navigateAfterLogin();
    } catch (error: unknown) {
      this.errorMessage = this.getLoginErrorMessage(this.getErrorCode(error), this.getErrorMessage(error));
    } finally {
      this.loading = false;
    }
  }

  private async navigateAfterLogin(): Promise<void> {
    const activeAuctionId = await this.auctionService.getActiveAuctionId();
    await this.router.navigateByUrl(activeAuctionId ? '/dashboard' : '/auction-settings');
  }
}
