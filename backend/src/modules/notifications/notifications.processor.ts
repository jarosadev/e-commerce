import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { EnvConfig } from '../../config/env.validation';
import { NOTIFICATIONS_QUEUE, NOTIFICATION_JOBS } from './notifications.constants';
import {
  AbandonedCartRecoveryJobData,
  OrderCreatedCustomerJobData,
  OrderCreatedSellerJobData,
  OrderPaymentRejectedJobData,
  OrderPaymentVerifiedJobData,
  OrderStatusUpdatedJobData,
  OtpVerificationJobData,
  PasswordResetOtpJobData,
  SubscriptionExpiringSoonJobData,
  SubscriptionGracePeriodJobData,
  SubscriptionPaymentApprovedJobData,
  SubscriptionPaymentRejectedJobData,
  SubscriptionSuspendedJobData,
  WelcomeJobData,
} from './notifications.types';

interface RenderedEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHttpUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function wrapEmailHtml(brandName: string, title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="font-family: Arial, Helvetica, sans-serif; background-color: #f8fafc; color: #0f172a; margin: 0; padding: 24px;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td align="center">
          <table width="600" cellpadding="0" cellspacing="0" role="presentation" style="max-width: 600px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px;">
            <tr>
              <td>
                <p style="margin: 0 0 12px; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb;">
                  ${escapeHtml(brandName)}
                </p>
                <h1 style="margin: 0 0 16px; font-size: 22px; color: #0f172a;">
                  ${escapeHtml(title)}
                </h1>
                ${bodyHtml}
                <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0 16px;" />
                <p style="margin: 0; font-size: 12px; color: #64748b;">
                  Este correo fue enviado automáticamente por ${escapeHtml(brandName)}. Si no solicitaste esta acción, puedes ignorar este mensaje.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

@Processor(NOTIFICATIONS_QUEUE)
export class NotificationsProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(NotificationsProcessor.name);
  private readonly transporter: nodemailer.Transporter<SMTPTransport.SentMessageInfo>;
  private readonly fromAddress: string;
  private readonly platformName: string;

  constructor(private readonly config: ConfigService<EnvConfig, true>) {
    super();

    const host = this.config.get('SMTP_HOST', { infer: true });
    const port = this.config.get('SMTP_PORT', { infer: true });
    const secure = this.config.get('SMTP_SECURE', { infer: true });
    const user = this.config.get('SMTP_USER', { infer: true }).trim();
    const pass = this.config.get('SMTP_PASS', { infer: true }).trim();

    const mailFromName = this.config.get('MAIL_FROM_NAME', { infer: true });
    const mailFromAddress = this.config.get('MAIL_FROM_ADDRESS', { infer: true });
    this.platformName = this.config.get('PLATFORM_NAME', { infer: true });
    this.fromAddress = `"${mailFromName}" <${mailFromAddress}>`;

    const transportOptions: SMTPTransport.Options = {
      host,
      port,
      secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    };

    this.transporter = nodemailer.createTransport(transportOptions);
  }

  async process(job: Job<unknown, void, string>): Promise<void> {
    const email = this.renderEmail(job.name, job.data);

    await this.transporter.sendMail({
      from: this.fromAddress,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });

    this.logger.log(`Correo [${job.name}] enviado a ${email.to}`);
  }

  private renderEmail(jobName: string, data: unknown): RenderedEmail {
    switch (jobName) {
      case NOTIFICATION_JOBS.OTP_VERIFICATION:
        return this.renderOtpVerification(data as OtpVerificationJobData);
      case NOTIFICATION_JOBS.PASSWORD_RESET_OTP:
        return this.renderPasswordResetOtp(data as PasswordResetOtpJobData);
      case NOTIFICATION_JOBS.WELCOME:
        return this.renderWelcome(data as WelcomeJobData);
      case NOTIFICATION_JOBS.SUBSCRIPTION_PAYMENT_APPROVED:
        return this.renderSubscriptionPaymentApproved(data as SubscriptionPaymentApprovedJobData);
      case NOTIFICATION_JOBS.SUBSCRIPTION_PAYMENT_REJECTED:
        return this.renderSubscriptionPaymentRejected(data as SubscriptionPaymentRejectedJobData);
      case NOTIFICATION_JOBS.SUBSCRIPTION_EXPIRING_SOON:
        return this.renderSubscriptionExpiringSoon(data as SubscriptionExpiringSoonJobData);
      case NOTIFICATION_JOBS.SUBSCRIPTION_GRACE_PERIOD:
        return this.renderSubscriptionGracePeriod(data as SubscriptionGracePeriodJobData);
      case NOTIFICATION_JOBS.SUBSCRIPTION_SUSPENDED:
        return this.renderSubscriptionSuspended(data as SubscriptionSuspendedJobData);
      case NOTIFICATION_JOBS.ORDER_CREATED_CUSTOMER:
        return this.renderOrderCreatedCustomer(data as OrderCreatedCustomerJobData);
      case NOTIFICATION_JOBS.ORDER_CREATED_SELLER:
        return this.renderOrderCreatedSeller(data as OrderCreatedSellerJobData);
      case NOTIFICATION_JOBS.ORDER_PAYMENT_VERIFIED:
        return this.renderOrderPaymentVerified(data as OrderPaymentVerifiedJobData);
      case NOTIFICATION_JOBS.ORDER_PAYMENT_REJECTED:
        return this.renderOrderPaymentRejected(data as OrderPaymentRejectedJobData);
      case NOTIFICATION_JOBS.ORDER_STATUS_UPDATED:
        return this.renderOrderStatusUpdated(data as OrderStatusUpdatedJobData);
      case NOTIFICATION_JOBS.ABANDONED_CART_RECOVERY:
        return this.renderAbandonedCartRecovery(data as AbandonedCartRecoveryJobData);
      default:
        throw new Error(`Tipo de notificación desconocido: ${jobName}`);
    }
  }

  private renderOtpVerification(payload: OtpVerificationJobData): RenderedEmail {
    const brandName = payload.storeName?.trim() || this.platformName;
    const subject = `Código de verificación (${brandName}): ${payload.otpCode}`;
    const text = [
      `Hola ${payload.fullName},`,
      '',
      `Tu código de verificación para ${brandName} es: ${payload.otpCode}`,
      `Este código expira en ${payload.expiresInMinutes} minutos.`,
    ].join('\n');

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.fullName)}</strong>,
      </p>
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5;">
        Usa el siguiente código OTP para verificar tu correo en <strong>${escapeHtml(brandName)}</strong>:
      </p>
      <div style="background: #f1f5f9; border-radius: 8px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 0.25em; color: #0f172a; margin: 16px 0;">
        ${escapeHtml(payload.otpCode)}
      </div>
      <p style="margin: 0; font-size: 14px; color: #475569;">
        Este código expira en <strong>${escapeHtml(payload.expiresInMinutes)} minutos</strong>.
      </p>
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(brandName, 'Verifica tu correo electrónico', bodyHtml),
    };
  }

  private renderPasswordResetOtp(payload: PasswordResetOtpJobData): RenderedEmail {
    const brandName = payload.storeName?.trim() || this.platformName;
    const subject = `Restablece tu contraseña en ${brandName}`;
    const text = [
      `Hola ${payload.fullName},`,
      '',
      `Recibimos una solicitud para restablecer tu contraseña en ${brandName}.`,
      `Tu código de recuperación es: ${payload.otpCode}`,
      `Este código expira en ${payload.expiresInMinutes} minutos.`,
    ].join('\n');

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.fullName)}</strong>,
      </p>
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5;">
        Recibimos una solicitud para restablecer tu contraseña en <strong>${escapeHtml(brandName)}</strong>. Ingresa el siguiente código OTP:
      </p>
      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 0.25em; color: #991b1b; margin: 16px 0;">
        ${escapeHtml(payload.otpCode)}
      </div>
      <p style="margin: 0; font-size: 14px; color: #475569;">
        Este código expira en <strong>${escapeHtml(payload.expiresInMinutes)} minutos</strong>.
      </p>
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(brandName, 'Restablecimiento de contraseña', bodyHtml),
    };
  }

  private renderWelcome(payload: WelcomeJobData): RenderedEmail {
    const brandName = payload.storeName?.trim() || this.platformName;
    const subject = `¡Bienvenido a ${brandName}!`;
    const safeLoginUrl = sanitizeHttpUrl(payload.loginUrl);
    const loginLine = safeLoginUrl ? `Ingresa aquí: ${safeLoginUrl}` : '';
    const text = [
      `¡Hola ${payload.fullName}!`,
      '',
      `Tu cuenta en ${brandName} ya está verificada y lista para usar.`,
      loginLine,
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeLoginUrl
      ? `<p style="margin: 20px 0 0;">
          <a href="${escapeHtml(safeLoginUrl)}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Ir a mi cuenta
          </a>
        </p>`
      : '';

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        ¡Hola <strong>${escapeHtml(payload.fullName)}</strong>!
      </p>
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Te damos la bienvenida a <strong>${escapeHtml(brandName)}</strong>. Tu cuenta ha sido activada exitosamente.
      </p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(brandName, `Bienvenido a ${brandName}`, bodyHtml),
    };
  }

  private renderSubscriptionPaymentApproved(
    payload: SubscriptionPaymentApprovedJobData,
  ): RenderedEmail {
    const subject = `Pago de suscripción aprobado — ${payload.storeName}`;
    const referenceText = payload.externalReference
      ? `Referencia: ${payload.externalReference}`
      : '';
    const text = [
      `Hola ${payload.ownerName},`,
      '',
      `Tu pago de suscripción para la tienda ${payload.storeName} (${payload.planName}) fue aprobado.`,
      `Monto: ${payload.amount} ${payload.currency}`,
      referenceText,
    ]
      .filter(Boolean)
      .join('\n');

    const referenceHtml = payload.externalReference
      ? `<li><strong>Referencia:</strong> ${escapeHtml(payload.externalReference)}</li>`
      : '';

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.ownerName)}</strong>,
      </p>
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5;">
        Confirmamos que el pago de suscripción para tu tienda <strong>${escapeHtml(payload.storeName)}</strong> ha sido aprobado.
      </p>
      <ul style="margin: 0 0 16px; padding-left: 20px; font-size: 14px; line-height: 1.7; color: #334155;">
        <li><strong>Plan:</strong> ${escapeHtml(payload.planName)}</li>
        <li><strong>Monto:</strong> ${escapeHtml(payload.amount)} ${escapeHtml(payload.currency)}</li>
        ${referenceHtml}
      </ul>
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(this.platformName, 'Suscripción activada', bodyHtml),
    };
  }

  private renderSubscriptionPaymentRejected(
    payload: SubscriptionPaymentRejectedJobData,
  ): RenderedEmail {
    const subject = `Comprobante de pago rechazado — ${payload.storeName}`;
    const reasonText = payload.reason
      ? `Motivo indicado: ${payload.reason}`
      : 'Por favor verifica los datos de la transferencia y vuelve a subir tu comprobante.';
    const referenceText = payload.externalReference
      ? `Referencia: ${payload.externalReference}`
      : '';
    const text = [
      `Hola ${payload.ownerName},`,
      '',
      `No pudimos validar el pago de suscripción de tu tienda ${payload.storeName} (${payload.planName}).`,
      `Monto: ${payload.amount} ${payload.currency}`,
      referenceText,
      reasonText,
    ]
      .filter(Boolean)
      .join('\n');

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.ownerName)}</strong>,
      </p>
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5;">
        El comprobante de pago para tu tienda <strong>${escapeHtml(payload.storeName)}</strong> (${escapeHtml(payload.planName)}) fue rechazado.
      </p>
      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 14px; margin: 0 0 16px; color: #991b1b; font-size: 14px;">
        <strong>Motivo:</strong> ${escapeHtml(payload.reason ?? 'Comprobante inválido o ilegible.')}
      </div>
      <ul style="margin: 0 0 16px; padding-left: 20px; font-size: 14px; line-height: 1.7; color: #334155;">
        <li><strong>Monto reportado:</strong> ${escapeHtml(payload.amount)} ${escapeHtml(payload.currency)}</li>
        ${payload.externalReference ? `<li><strong>Referencia:</strong> ${escapeHtml(payload.externalReference)}</li>` : ''}
      </ul>
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(this.platformName, 'Pago no aprobado', bodyHtml),
    };
  }

  private renderSubscriptionExpiringSoon(payload: SubscriptionExpiringSoonJobData): RenderedEmail {
    const subject = `Tu suscripción de ${payload.storeName} vence en ${payload.daysRemaining} días`;
    const safeBillingUrl = sanitizeHttpUrl(payload.billingUrl);
    const text = [
      `Hola ${payload.ownerName},`,
      '',
      `Tu plan ${payload.planName} para la tienda ${payload.storeName} vence el ${payload.expiresAt} (${payload.daysRemaining} días restantes).`,
      'Renueva a tiempo para mantener tu tienda online sin interrupciones.',
      safeBillingUrl ? `Gestionar facturación: ${safeBillingUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeBillingUrl
      ? `<p style="margin: 20px 0 0;">
          <a href="${escapeHtml(safeBillingUrl)}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Renovar suscripción
          </a>
        </p>`
      : '';

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.ownerName)}</strong>,
      </p>
      <p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5;">
        Te recordamos que la suscripción <strong>${escapeHtml(payload.planName)}</strong> de <strong>${escapeHtml(payload.storeName)}</strong> vencerá en <strong>${escapeHtml(payload.daysRemaining)} días</strong> (${escapeHtml(payload.expiresAt)}).
      </p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(this.platformName, 'Recordatorio de renovación', bodyHtml),
    };
  }

  private renderSubscriptionGracePeriod(payload: SubscriptionGracePeriodJobData): RenderedEmail {
    const subject = `Acción requerida: ${payload.storeName} ingresó en período de gracia (${payload.graceDays} días)`;
    const safeBillingUrl = sanitizeHttpUrl(payload.billingUrl);
    const text = [
      `Hola ${payload.ownerName},`,
      '',
      `La suscripción ${payload.planName} de tu tienda ${payload.storeName} ha vencido.`,
      `Tienes un período de gracia de ${payload.graceDays} días (hasta ${payload.graceEndsAt}) antes de la suspensión automática.`,
      safeBillingUrl ? `Regularizar pago aquí: ${safeBillingUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeBillingUrl
      ? `<p style="margin: 20px 0 0;">
          <a href="${escapeHtml(safeBillingUrl)}" style="display: inline-block; background: #d97706; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Regularizar suscripción
          </a>
        </p>`
      : '';

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.ownerName)}</strong>,
      </p>
      <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 14px; margin: 0 0 16px; color: #92400e; font-size: 14px;">
        Tu tienda <strong>${escapeHtml(payload.storeName)}</strong> entró en estado <strong>Pago Pendiente (Período de Gracia)</strong> hasta el <strong>${escapeHtml(payload.graceEndsAt)}</strong>.
      </div>
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Regulariza tu suscripción (<strong>${escapeHtml(payload.planName)}</strong>) dentro de los próximos <strong>${escapeHtml(payload.graceDays)} días</strong> para evitar la suspensión automática de tu tienda.
      </p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(this.platformName, 'Período de gracia activado', bodyHtml),
    };
  }

  private renderSubscriptionSuspended(payload: SubscriptionSuspendedJobData): RenderedEmail {
    const subject = `Tienda suspendida por vencimiento — ${payload.storeName}`;
    const safeBillingUrl = sanitizeHttpUrl(payload.billingUrl);
    const text = [
      `Hola ${payload.ownerName},`,
      '',
      `El período de gracia finalizó y tu tienda ${payload.storeName} (${payload.planName}) ha sido suspendida temporalmente.`,
      'Tus datos, catálogo y clientes siguen intactos. Registra tu pago para reactivarla inmediatamente.',
      safeBillingUrl ? `Reactivar tienda: ${safeBillingUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeBillingUrl
      ? `<p style="margin: 20px 0 0;">
          <a href="${escapeHtml(safeBillingUrl)}" style="display: inline-block; background: #dc2626; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Reactivar mi tienda
          </a>
        </p>`
      : '';

    const bodyHtml = `
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Hola <strong>${escapeHtml(payload.ownerName)}</strong>,
      </p>
      <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 14px; margin: 0 0 16px; color: #991b1b; font-size: 14px;">
        Tu tienda <strong>${escapeHtml(payload.storeName)}</strong> fue suspendida temporalmente al finalizar el período de gracia.
      </div>
      <p style="margin: 0 0 12px; font-size: 15px; line-height: 1.5;">
        Toda tu información permanece segura. En cuanto registres o apruebes el pago de tu plan <strong>${escapeHtml(payload.planName)}</strong>, tu tienda volverá a estar online de inmediato.
      </p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(this.platformName, 'Suscripción suspendida', bodyHtml),
    };
  }

  private renderOrderCreatedCustomer(payload: OrderCreatedCustomerJobData): RenderedEmail {
    const subject = `Pedido ${payload.orderNumber} recibido en ${payload.storeName}`;
    const safeUrl = sanitizeHttpUrl(payload.orderUrl);
    const text = [
      `Hola ${payload.customerName},`,
      '',
      `Recibimos tu pedido ${payload.orderNumber} en ${payload.storeName}.`,
      `Artículos: ${payload.itemsCount} · Total: ${payload.grandTotal} ${payload.currency}`,
      payload.paymentMethodTitle ? `Método de pago: ${payload.paymentMethodTitle}` : '',
      safeUrl ? `Seguimiento del pedido: ${safeUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeUrl
      ? `<p style="margin: 20px 0 0;"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;">Ver mi pedido</a></p>`
      : '';

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escapeHtml(payload.customerName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:15px;">Tu pedido <strong>${escapeHtml(payload.orderNumber)}</strong> fue registrado correctamente en <strong>${escapeHtml(payload.storeName)}</strong>.</p>
      <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;line-height:1.7;color:#334155;">
        <li><strong>Artículos:</strong> ${escapeHtml(payload.itemsCount)}</li>
        <li><strong>Total:</strong> ${escapeHtml(payload.grandTotal)} ${escapeHtml(payload.currency)}</li>
        <li><strong>Canal:</strong> ${escapeHtml(payload.checkoutChannel)}</li>
        ${payload.paymentMethodTitle ? `<li><strong>Método de pago:</strong> ${escapeHtml(payload.paymentMethodTitle)}</li>` : ''}
      </ul>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(payload.storeName, `Pedido ${payload.orderNumber} recibido`, bodyHtml),
    };
  }

  private renderOrderCreatedSeller(payload: OrderCreatedSellerJobData): RenderedEmail {
    const subject = `Nueva venta ${payload.orderNumber} (${payload.grandTotal} ${payload.currency}) — ${payload.storeName}`;
    const safeUrl = sanitizeHttpUrl(payload.dashboardUrl);
    const receiptNote = payload.hasReceipt
      ? 'El comprador ya adjuntó un comprobante listo para validar.'
      : 'A la espera del comprobante de pago o coordinación por WhatsApp.';

    const text = [
      `Nueva orden registrada en ${payload.storeName}: ${payload.orderNumber}`,
      `Comprador: ${payload.customerName}`,
      `Total: ${payload.grandTotal} ${payload.currency} (${payload.checkoutChannel})`,
      receiptNote,
      safeUrl ? `Gestionar pedido: ${safeUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeUrl
      ? `<p style="margin:20px 0 0;"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;">Abrir Bandeja de Pedidos</a></p>`
      : '';

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Recibiste un nuevo pedido en <strong>${escapeHtml(payload.storeName)}</strong>.</p>
      <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;line-height:1.7;color:#334155;">
        <li><strong>Orden:</strong> ${escapeHtml(payload.orderNumber)}</li>
        <li><strong>Cliente:</strong> ${escapeHtml(payload.customerName)}</li>
        <li><strong>Total:</strong> ${escapeHtml(payload.grandTotal)} ${escapeHtml(payload.currency)}</li>
        <li><strong>Canal:</strong> ${escapeHtml(payload.checkoutChannel)}</li>
      </ul>
      <p style="margin:0;font-size:14px;color:#334155;">${escapeHtml(receiptNote)}</p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(payload.storeName, `Nueva orden ${payload.orderNumber}`, bodyHtml),
    };
  }

  private renderOrderPaymentVerified(payload: OrderPaymentVerifiedJobData): RenderedEmail {
    const subject = `Pago verificado para tu pedido ${payload.orderNumber} — ${payload.storeName}`;
    const text = [
      `Hola ${payload.customerName},`,
      '',
      `¡Confirmamos tu pago de ${payload.grandTotal} ${payload.currency} para el pedido ${payload.orderNumber}!`,
      'Estamos preparando tu orden para despacho.',
    ].join('\n');

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escapeHtml(payload.customerName)}</strong>,</p>
      <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;padding:14px;margin:0 0 16px;color:#065f46;font-size:14px;">
        Confirmamos el pago de <strong>${escapeHtml(payload.grandTotal)} ${escapeHtml(payload.currency)}</strong> para tu pedido <strong>${escapeHtml(payload.orderNumber)}</strong>.
      </div>
      <p style="margin:0;font-size:15px;">Te avisaremos apenas tu paquete salga a camino.</p>
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(payload.storeName, 'Pago confirmado', bodyHtml),
    };
  }

  private renderOrderPaymentRejected(payload: OrderPaymentRejectedJobData): RenderedEmail {
    const subject = `Acción requerida: comprobante rechazado en pedido ${payload.orderNumber}`;
    const safeUrl = sanitizeHttpUrl(payload.orderUrl);
    const reason = payload.reason || 'El comprobante no pudo ser verificado.';
    const text = [
      `Hola ${payload.customerName},`,
      '',
      `El comprobante cargado para tu pedido ${payload.orderNumber} en ${payload.storeName} fue rechazado.`,
      `Motivo: ${reason}`,
      safeUrl ? `Sube un nuevo comprobante aquí: ${safeUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const ctaHtml = safeUrl
      ? `<p style="margin:20px 0 0;"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#dc2626;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px;">Subir nuevo comprobante</a></p>`
      : '';

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escapeHtml(payload.customerName)}</strong>,</p>
      <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:14px;margin:0 0 16px;color:#991b1b;font-size:14px;">
        <strong>Motivo del rechazo:</strong> ${escapeHtml(reason)}
      </div>
      <p style="margin:0;font-size:14px;">Por favor carga un comprobante legible para tu pedido <strong>${escapeHtml(payload.orderNumber)}</strong> antes de que venza la reserva de stock.</p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(payload.storeName, 'Comprobante requiere corrección', bodyHtml),
    };
  }

  private renderOrderStatusUpdated(payload: OrderStatusUpdatedJobData): RenderedEmail {
    const statusLabels: Record<string, string> = {
      PREPARING: 'En preparación',
      SHIPPED: 'Enviado',
      DELIVERED: 'Entregado',
      CANCELLED: 'Cancelado',
    };
    const label = statusLabels[payload.status] ?? payload.status;
    const subject = `Tu pedido ${payload.orderNumber} ahora está: ${label} — ${payload.storeName}`;
    const safeTrackingUrl = sanitizeHttpUrl(payload.trackingUrl);

    const text = [
      `Hola ${payload.customerName},`,
      '',
      `Tu pedido ${payload.orderNumber} en ${payload.storeName} cambió de estado a: ${label}.`,
      payload.carrierName ? `Transporte: ${payload.carrierName}` : '',
      payload.trackingCode ? `Código de seguimiento: ${payload.trackingCode}` : '',
      safeTrackingUrl ? `Rastrear envío: ${safeTrackingUrl}` : '',
      payload.note ? `Nota: ${payload.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const trackingHtml =
      payload.carrierName || payload.trackingCode
        ? `<div style="background:#f1f5f9;border-radius:8px;padding:14px;margin:14px 0;font-size:14px;color:#0f172a;">
            ${payload.carrierName ? `<div><strong>Transporte:</strong> ${escapeHtml(payload.carrierName)}</div>` : ''}
            ${payload.trackingCode ? `<div><strong>Guía / Tracking:</strong> ${escapeHtml(payload.trackingCode)}</div>` : ''}
            ${safeTrackingUrl ? `<div style="margin-top:8px;"><a href="${escapeHtml(safeTrackingUrl)}" style="color:#2563eb;font-weight:600;">Rastrear paquete</a></div>` : ''}
          </div>`
        : '';

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escapeHtml(payload.customerName)}</strong>,</p>
      <p style="margin:0 0 12px;font-size:15px;">Tu pedido <strong>${escapeHtml(payload.orderNumber)}</strong> en <strong>${escapeHtml(payload.storeName)}</strong> pasó al estado <strong>${escapeHtml(label)}</strong>.</p>
      ${trackingHtml}
      ${payload.note ? `<p style="margin:12px 0 0;font-size:14px;color:#475569;"><strong>Nota:</strong> ${escapeHtml(payload.note)}</p>` : ''}
    `;

    return {
      to: payload.to,
      subject,
      text,
      html: wrapEmailHtml(payload.storeName, `Actualización de pedido: ${label}`, bodyHtml),
    };
  }

  private renderAbandonedCartRecovery(payload: AbandonedCartRecoveryJobData): RenderedEmail {
    const subject = `Tu carrito te espera en ${payload.storeName} (${payload.itemsCount} artículo${payload.itemsCount === 1 ? '' : 's'})`;
    const safeUrl = sanitizeHttpUrl(payload.recoveryUrl);
    const items = payload.itemsPreview.slice(0, 6);

    const textLines = [
      `Hola ${payload.customerName},`,
      '',
      `Guardamos los productos que dejaste en tu carrito de ${payload.storeName}:`,
      ...items.map(
        (item) =>
          `- ${item.productName} (${item.variantTitle}) x${item.quantity} — ${item.unitPrice} ${payload.currency}`,
      ),
      '',
      `Total estimado: ${payload.estimatedTotal} ${payload.currency}`,
      safeUrl ? `Retoma tu compra con un clic aquí: ${safeUrl}` : '',
    ].filter(Boolean);

    const itemsRowsHtml = items
      .map(
        (item) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-size:14px;color:#0f172a;">
              <strong>${escapeHtml(item.productName)}</strong><br />
              <span style="font-size:12px;color:#64748b;">${escapeHtml(item.variantTitle)} · Cant: ${escapeHtml(item.quantity)}</span>
            </td>
            <td align="right" style="padding:8px 0;border-bottom:1px solid #e2e8f0;font-size:14px;font-weight:600;color:#0f172a;">
              ${escapeHtml(item.unitPrice)} ${escapeHtml(payload.currency)}
            </td>
          </tr>`,
      )
      .join('');

    const ctaHtml = safeUrl
      ? `<p style="margin:22px 0 0;"><a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:8px;">Retomar mi carrito ahora</a></p>`
      : '';

    const bodyHtml = `
      <p style="margin:0 0 12px;font-size:15px;">Hola <strong>${escapeHtml(payload.customerName)}</strong>,</p>
      <p style="margin:0 0 16px;font-size:15px;">Notamos que dejaste productos listos en tu carrito de <strong>${escapeHtml(payload.storeName)}</strong>. Los guardamos para que puedas completar tu pedido cuando gustes.</p>
      <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin:0 0 16px;">
        ${itemsRowsHtml}
      </table>
      <p style="margin:0;font-size:15px;font-weight:700;color:#0f172a;">Total estimado: ${escapeHtml(payload.estimatedTotal)} ${escapeHtml(payload.currency)}</p>
      ${ctaHtml}
    `;

    return {
      to: payload.to,
      subject,
      text: textLines.join('\n'),
      html: wrapEmailHtml(payload.storeName, 'Tus productos te están esperando', bodyHtml),
    };
  }

  async onModuleDestroy(): Promise<void> {
    this.transporter.close();
    try {
      await this.worker.close();
    } catch {
      // Worker no inicializado cuando se crea el contexto sin app.init() (ej. export-openapi)
    }
  }
}
