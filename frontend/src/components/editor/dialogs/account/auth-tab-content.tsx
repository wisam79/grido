import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/huge-icon';
import { EnvelopeSimple, Key, Lock, User } from '@/components/ui/icons';
import { GoogleIcon } from '@/components/ui/image-icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FOCUS_RING } from '@/lib/ui/ui-compliance';
import { cn } from '@/lib/utils';

import { AccountErrorAlert } from './account-error-alert';

import type { useAuthForms } from './use-auth-forms';

export type AuthFormsApi = ReturnType<typeof useAuthForms>;

/**
 * 🧭 تبويب المصادقة: Google OAuth، دخول/تسجيل بالبريد، كشف OTP،
 * واستعادة كلمة المرور بكود OTP — كان JSX هذا مضمّناً في AccountLicenseModal.
 */
export function AuthTabContent({ forms }: { forms: AuthFormsApi }) {
  const {
    authMode,
    setAuthMode,
    name,
    setName,
    email,
    setEmail,
    password,
    setPassword,
    loading,
    loadingGoogle,
    resending,
    resendCooldown,
    error,
    setError,
    showOtp,
    setShowOtp,
    otpCode,
    setOtpCode,
    showRecoveryOtp,
    setShowRecoveryOtp,
    recoveryOtp,
    setRecoveryOtp,
    newPassword,
    setNewPassword,
    handleGoogleLogin,
    handleResendOTP,
    handleAuth,
    handleResetPassword,
    handleVerifyRecovery,
  } = forms;

  return showRecoveryOtp ? (
    <form onSubmit={handleVerifyRecovery} className="space-y-3">
      <AccountErrorAlert error={error} />
      <div className="space-y-1">
        <Label htmlFor="recovery-email" className="text-xs font-bold text-foreground/90">
          البريد الإلكتروني
        </Label>
        <div className="relative" dir="ltr">
          <EnvelopeSimple
            aria-hidden="true"
            className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
          />
          <Input
            id="recovery-email"
            type="email"
            dir="ltr"
            placeholder="name@example.com"
            className="ps-9 h-9 text-xs rounded-md"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="recovery-otp" className="text-xs font-bold text-foreground/90">
          كود الاستعادة (OTP)
        </Label>
        <div className="relative" dir="ltr">
          <Key
            aria-hidden="true"
            className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
          />
          <Input
            id="recovery-otp"
            type="text"
            placeholder="123456"
            maxLength={6}
            className="ps-9 h-9 text-xs tracking-widest text-center font-mono rounded-md"
            required
            value={recoveryOtp}
            onChange={(e) => setRecoveryOtp(e.target.value)}
            dir="ltr"
          />
        </div>
        <p className="text-xs text-muted-foreground text-center">
          أدخل كود الاستعادة المرسل إلى {email}
        </p>
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label htmlFor="recovery-new-password" className="text-xs font-bold text-foreground/90">
            كلمة المرور الجديدة
          </Label>
          <span className="text-micro text-muted-foreground font-sans">
            8 أحرف على الأقل (حروف وأرقام)
          </span>
        </div>
        <div className="relative">
          <Lock
            aria-hidden="true"
            className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
          />
          <Input
            id="recovery-new-password"
            type="password"
            placeholder="••••••••"
            className="ps-9 h-9 text-xs rounded-md"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </div>
      </div>
      <Button
        type="submit"
        className="w-full h-9 text-xs font-bold rounded-md shadow-sm gap-1.5 cursor-pointer"
        disabled={loading}
      >
        {loading ? (
          <>
            <Spinner className="w-4 h-4" size={16} />
            <span>جاري الحفظ ...</span>
          </>
        ) : (
          'حفظ وتسجيل الدخول'
        )}
      </Button>
      <div className="text-center pt-1">
        <button
          type="button"
          onClick={() => {
            setShowRecoveryOtp(false);
            setError(null);
          }}
          className={cn(
            'text-xs text-muted-foreground hover:text-foreground font-medium cursor-pointer rounded-sm',
            FOCUS_RING,
          )}
        >
          عودة لتسجيل الدخول
        </button>
      </div>
    </form>
  ) : (
    <>
      {/* زر الدخول السريع عبر Google في مقدمة التفاعل */}
      <Button
        type="button"
        onClick={handleGoogleLogin}
        variant="outline"
        className="w-full h-9 text-xs font-bold gap-2.5 border-border/80 dark:border-white/15 bg-background hover:bg-muted/70 dark:bg-card/80 dark:hover:bg-accent rounded-md shadow-2xs hover:shadow-xs transition-colors cursor-pointer group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        disabled={loading || loadingGoogle}
      >
        {loadingGoogle ? (
          <>
            <Spinner className="w-4 h-4 text-primary" size={16} />
            <span>جاري الدخول عبر Google ...</span>
          </>
        ) : (
          <>
            <GoogleIcon className="w-4 h-4 shrink-0" />
            <span className="font-semibold text-foreground/90 group-hover:text-foreground">
              متابعة باستخدام Google
            </span>
          </>
        )}
      </Button>

      <div className="relative flex py-0.5 items-center">
        <div className="flex-grow border-t border-border/40"></div>
        <span className="flex-shrink mx-3 text-micro text-muted-foreground font-medium">
          أو بالبريد الإلكتروني
        </span>
        <div className="flex-grow border-t border-border/40"></div>
      </div>

      <form onSubmit={handleAuth} className="space-y-3">
        <AccountErrorAlert error={error} />
        {showOtp ? (
          <div className="space-y-2.5">
            <Label htmlFor="verify-otp" className="text-xs font-bold text-foreground/90">
              كود التحقق (OTP)
            </Label>
            <div className="relative" dir="ltr">
              <Key
                aria-hidden="true"
                className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
              />
              <Input
                id="verify-otp"
                type="text"
                placeholder="123456"
                maxLength={6}
                className="ps-9 h-9 text-xs tracking-widest text-center font-mono rounded-md"
                required
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                dir="ltr"
              />
            </div>
            <p className="text-xs text-muted-foreground text-center">تم إرسال الكود إلى {email}</p>

            <Button
              type="submit"
              className="w-full h-9 text-xs font-bold rounded-md shadow-sm gap-1.5 cursor-pointer"
              disabled={loading}
            >
              {loading ? (
                <>
                  <Spinner className="w-4 h-4" size={16} />
                  <span>جاري تأكيد الكود ...</span>
                </>
              ) : (
                'تأكيد الكود والدخول'
              )}
            </Button>

            <div className="flex items-center justify-between text-xs pt-2 border-t border-border/40 mt-2">
              <button
                type="button"
                onClick={handleResendOTP}
                disabled={resending || resendCooldown > 0}
                className={cn(
                  'text-primary hover:underline font-semibold disabled:opacity-50 disabled:no-underline cursor-pointer rounded-sm',
                  FOCUS_RING,
                )}
              >
                {resending ? (
                  <span className="flex items-center gap-1">
                    <Spinner className="w-3.5 h-3.5 inline" size={14} /> جاري الإرسال ...
                  </span>
                ) : resendCooldown > 0 ? (
                  `إعادة الإرسال بعد (${resendCooldown} ث)`
                ) : (
                  'إعادة إرسال الكود'
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowOtp(false);
                  setError(null);
                }}
                className={cn(
                  'text-muted-foreground hover:text-foreground cursor-pointer font-medium rounded-sm',
                  FOCUS_RING,
                )}
              >
                تغيير البريد
              </button>
            </div>
          </div>
        ) : (
          <>
            {authMode === 'register' && (
              <div className="space-y-1">
                <Label htmlFor="register-name" className="text-xs font-bold text-foreground/90">
                  الاسم الكامل
                </Label>
                <div className="relative">
                  <User
                    aria-hidden="true"
                    className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
                  />
                  <Input
                    id="register-name"
                    placeholder="الاسم"
                    className="ps-9 h-9 text-xs rounded-md"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="auth-email" className="text-xs font-bold text-foreground/90">
                البريد الإلكتروني
              </Label>
              <div className="relative" dir="ltr">
                <EnvelopeSimple
                  aria-hidden="true"
                  className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
                />
                <Input
                  id="auth-email"
                  type="email"
                  dir="ltr"
                  placeholder="name@example.com"
                  className="ps-9 h-9 text-xs rounded-md"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="auth-password" className="text-xs font-bold text-foreground/90">
                  كلمة المرور
                </Label>
                {authMode === 'register' && (
                  <span className="text-micro text-muted-foreground font-sans">
                    8 أحرف على الأقل (حروف وأرقام)
                  </span>
                )}
                {authMode === 'login' && (
                  <button
                    type="button"
                    onClick={handleResetPassword}
                    disabled={loading}
                    className={cn(
                      'text-xs text-primary hover:underline font-semibold disabled:opacity-50 disabled:no-underline cursor-pointer rounded-sm',
                      FOCUS_RING,
                    )}
                  >
                    نسيت كلمة المرور؟
                  </button>
                )}
              </div>
              <div className="relative" dir="ltr">
                <Lock
                  aria-hidden="true"
                  className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 shrink-0"
                />
                <Input
                  id="auth-password"
                  type="password"
                  dir="ltr"
                  placeholder="••••••••"
                  className="ps-9 h-9 text-xs rounded-md"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>

            <Button
              type="submit"
              className="w-full h-9 text-xs font-bold rounded-md shadow-sm gap-1.5 cursor-pointer"
              disabled={loading || loadingGoogle}
            >
              {loading ? (
                <>
                  <Spinner className="w-4 h-4" size={16} />
                  <span>
                    {authMode === 'login' ? 'جاري تسجيل الدخول ...' : 'جاري إنشاء الحساب ...'}
                  </span>
                </>
              ) : authMode === 'login' ? (
                'تسجيل الدخول'
              ) : (
                'إنشاء حساب'
              )}
            </Button>
          </>
        )}
      </form>

      {!showOtp && (
        <div className="text-center pt-2 border-t border-border/30">
          <button
            type="button"
            onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}
            className={cn(
              'text-xs text-primary hover:underline font-bold cursor-pointer rounded-sm',
              FOCUS_RING,
            )}
          >
            {authMode === 'login' ? 'إنشاء حساب' : 'لديك حساب؟ تسجيل الدخول'}
          </button>
        </div>
      )}
    </>
  );
}
