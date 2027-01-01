import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Res,
  Req,
  Render,
  Query,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import crypto from 'crypto';
import { AppService } from './app.service';

type PriceMode = 'LOCKED' | 'MANUAL';

interface MobileSlipRow {
  id: any;
  bookingGroupId: string;
  roomNumber: string;
  roomType: 'AC' | 'Non-AC';
  guestName: string;
  mobile: string;
  payerRef: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  status: 'Confirmed' | 'Pending Verify' | 'Rejected' | 'Cancelled';
  isRejected: boolean;
  isPending: boolean;
  isConfirmed: boolean;
  priceMode: PriceMode;
  perNight: number;
  listedAmount: number;
  slipAmount: number;
  effectiveAmount: number;
  _bookingTimeMs?: number;
  _bookingTimeIst?: string;
}

interface TimeSlipGroup {
  slipKey: string;
  bookingGroupId: string;
  bookedAtMs: number;
  bookedAtIst: string;
  checkIn: string;
  checkOut: string;
  guestName: string;
  roomsCount: number;
  activeRoomsCount: number;
  confirmedTotal: number;
  pendingTotal: number;
  slipTotal: number;
  rows: MobileSlipRow[];
}

@Controller()
export class AppController {
  private showRoomPriceFlag = true;
  private priceModeFlag: PriceMode = 'MANUAL';
  private readonly hotelTimeZone = 'Asia/Kolkata';

  constructor(private readonly appService: AppService) {}

  private normalizeMobile(raw: string): string {
    return String(raw || '').replace(/\D/g, '').slice(-10);
  }

  private getQuickConfirmSecret(): string {
    return (
      process.env.QUICK_CONFIRM_SECRET ||
      process.env.ADMIN_SECRET ||
      'galaxy-palace-quick-confirm-secret'
    );
  }

  private signQuickConfirmToken(bookingId: number | string): string {
    return crypto
      .createHmac('sha256', this.getQuickConfirmSecret())
      .update(String(bookingId))
      .digest('hex');
  }

  private verifyQuickConfirmToken(
    bookingId: number | string,
    token?: string,
  ): boolean {
    if (!token) return false;
    const expected = this.signQuickConfirmToken(bookingId);
    const a = Buffer.from(String(token));
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private getBaseUrl(req?: Request): string {
    if (process.env.PUBLIC_BASE_URL) {
      return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
    }
    const host = req?.headers?.host || 'galaxy-palace.onrender.com';
    const proto =
      (req?.headers?.['x-forwarded-proto'] as string) ||
      (host.includes('localhost') ? 'http' : 'https');
    return `${proto}://${host}`;
  }

  private async notifyAdminWhatsApp(
    req: Request,
    payload: {
      bookingGroupId: string;
      guestName: string;
      mobile: string;
      payerMobile: string;
      checkIn: string;
      checkOut: string;
      nights: number;
      priceMode: PriceMode;
      totalAmount: number;
      rooms: Array<{ roomNumber: string; roomType: string; total: number }>;
      primaryBookingId?: number | string;
    },
  ): Promise<{ waMeUrl: string; sentViaApi: boolean }> {
    const adminWa = this.normalizeMobile(
      process.env.ADMIN_WHATSAPP_NUMBER || '',
    );
    const baseUrl = this.getBaseUrl(req);
    const confirmId = payload.primaryBookingId || payload.bookingGroupId;
    const token = this.signQuickConfirmToken(confirmId);
    const confirmUrl = `${baseUrl}/admin/quick-confirm/${encodeURIComponent(
      String(confirmId),
    )}?token=${encodeURIComponent(token)}&group=${encodeURIComponent(
      payload.bookingGroupId,
    )}`;

    const roomsText = payload.rooms
      .map((r) => `• Room ${r.roomNumber} (${r.roomType}): ₹${r.total}`)
      .join('\n');

    const message = [
      `🏨 *Hotel Galaxy Palace — New Booking Alert*`,
      `Group: ${payload.bookingGroupId}`,
      `Guest: ${payload.guestName} (${payload.mobile})`,
      `Payer UPI Ref: ${payload.payerMobile}`,
      `Stay: ${payload.checkIn} → ${payload.checkOut} (${payload.nights} nt)`,
      `Mode: ${payload.priceMode}`,
      roomsText,
      `💰 *Total Amount: ₹${payload.totalAmount}*`,
      ``,
      `✅ Price check karke confirm karein:`,
      confirmUrl,
    ].join('\n');

    const waMeUrl = adminWa
      ? `https://wa.me/91${adminWa}?text=${encodeURIComponent(message)}`
      : `https://wa.me/?text=${encodeURIComponent(message)}`;

    // Optional automatic push via CallMeBot / webhook if configured
    let sentViaApi = false;
    const webhookUrl = process.env.WHATSAPP_WEBHOOK_URL;
    if (webhookUrl && adminWa) {
      try {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: `91${adminWa}`,
            message,
            confirmUrl,
            bookingGroupId: payload.bookingGroupId,
            totalAmount: payload.totalAmount,
          }),
        });
        sentViaApi = true;
      } catch (err) {
        console.error('WhatsApp webhook error:', err);
      }
    }

    return { waMeUrl, sentViaApi };
  }

  private isBookingAdminConfirmed(booking: any): boolean {
    const statusStr = String(booking?.status || '').trim();
    const rawTxn = String(booking?.transactionId || '').trim();
    const isRejectedOrCancelled =
      statusStr === 'Rejected' ||
      statusStr === 'Cancelled' ||
      rawTxn === 'FAILED' ||
      rawTxn.startsWith('FAILED:');
    const isPending = rawTxn.startsWith('PENDING:');

    if (isRejectedOrCancelled || isPending) return false;
    return (
      statusStr === 'Confirmed' || statusStr === 'Paid' || rawTxn.length > 0
    );
  }

  private formatIstMeta(rawDate?: string | Date) {
    const dt = rawDate ? new Date(rawDate) : new Date();
    const safeDate = Number.isNaN(dt.getTime()) ? new Date() : dt;

    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: this.hotelTimeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(safeDate);

    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }

    const monthName = new Intl.DateTimeFormat('en-US', {
      timeZone: this.hotelTimeZone,
      month: 'long',
    }).format(safeDate);

    const day = map.day || '01';
    const month = map.month || '01';
    const year = map.year || '2026';
    const hour = map.hour || '12';
    const minute = map.minute || '00';
    const dayPeriod = (map.dayPeriod || 'PM').toUpperCase();

    return {
      timeZone: this.hotelTimeZone,
      day,
      month,
      monthName,
      year,
      monthYear: `${monthName} ${year}`,
      dateDisplay: `${day}-${month}-${year}`,
      dateTimeDisplay: `${day}-${month}-${year}, ${hour}:${minute} ${dayPeriod} IST`,
    };
  }

  private calculateNights(checkIn?: string, checkOut?: string): number {
    if (!checkIn || !checkOut) return 1;
    const inStr = String(checkIn).slice(0, 10);
    const outStr = String(checkOut).slice(0, 10);
    const start = new Date(`${inStr}T00:00:00+05:30`).getTime();
    const end = new Date(`${outStr}T00:00:00+05:30`).getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 1;
    return Math.max(1, Math.round((end - start) / (1000 * 60 * 60 * 24)));
  }

  private normalizeRoomType(room: any): 'AC' | 'Non-AC' {
    const raw = String(
      room?.type ?? room?.roomType ?? room?.category ?? '',
    ).toLowerCase();
    return raw.includes('non') ? 'Non-AC' : 'AC';
  }

  private async getShowPriceState(): Promise<boolean> {
    const serviceAny = this.appService as any;
    if (typeof serviceAny.getShowRoomPrice === 'function') {
      return Boolean(await serviceAny.getShowRoomPrice());
    }
    return this.showRoomPriceFlag;
  }

  private async getPriceModeState(): Promise<PriceMode> {
    const serviceAny = this.appService as any;
    if (typeof serviceAny.getPriceMode === 'function') {
      const mode = String(await serviceAny.getPriceMode()).toUpperCase();
      return mode === 'LOCKED' ? 'LOCKED' : 'MANUAL';
    }
    return this.priceModeFlag;
  }

  private parseRoomPriceMap(raw: any): Record<string, number> {
    const map: Record<string, number> = {};
    if (!raw) return map;

    let parsed = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return map;
      }
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        const num = Number(v);
        if (!Number.isNaN(num) && num >= 0) {
          map[String(k).trim()] = num;
        }
      }
    }
    return map;
  }

  private splitAmountAcrossRooms(total: number, count: number): number[] {
    if (count <= 0) return [];
    const safeTotal = Math.max(0, Math.round(Number(total) || 0));
    const base = Math.floor(safeTotal / count);
    let remainder = safeTotal - base * count;
    return Array.from({ length: count }, () => {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      return base + extra;
    });
  }

  private resolveBookingAmount(
    item: any,
    rowPriceMode: PriceMode,
    listedPerNight: number,
    nights: number,
  ): number {
    const manualOverride = Number(item?.manualAmount ?? 0);
    const isManualFlag = Boolean(item?.isManualAmount) || manualOverride > 0;
    const storedRoomAmt = Number(item?.roomAmount ?? 0);
    const storedRawAmt = Number(item?.amount ?? 0);

    if (rowPriceMode === 'MANUAL') {
      if (manualOverride > 0) return manualOverride;
      if (storedRoomAmt > 0) return storedRoomAmt;
      if (storedRawAmt > 0) return storedRawAmt;
      return listedPerNight > 0 ? listedPerNight * nights : 0;
    }

    if (isManualFlag && manualOverride > 0) return manualOverride;
    if (listedPerNight > 0) return listedPerNight * nights;
    if (storedRoomAmt > 0) return storedRoomAmt;
    return storedRawAmt;
  }

  private extractBookingTimeMs(item: any): number {
    const grp = String(item?.bookingGroupId || '').trim();
    const grpMatch = grp.match(/^GRP-(\d{10,15})-/);
    if (grpMatch) {
      const ts = Number(grpMatch[1]);
      if (!Number.isNaN(ts) && ts > 0) return ts;
    }

    const rawDate = item?.createdAt || item?.bookingDate || item?.bookedAt;
    if (rawDate) {
      const parsed = new Date(rawDate).getTime();
      if (!Number.isNaN(parsed)) return parsed;
    }

    return Number(item?.id) || 0;
  }

  private async buildMobileSlipData(
    cleanMobile: string,
    windowMinutes = 15,
  ): Promise<{
    rows: MobileSlipRow[];
    slips: TimeSlipGroup[];
    stayGroups: TimeSlipGroup[];
    summary: {
      totalSlips: number;
      totalRoomsBooked: number;
      activeRoomsCount: number;
      totalListed: number;
      totalPayable: number;
      confirmedTotal: number;
      pendingTotal: number;
    };
  }> {
    const rooms: any[] = (await this.appService.getAllRooms()) || [];
    const allBookings: any[] = (await this.appService.getAllBookings()) || [];
    const currentPriceMode = await this.getPriceModeState();

    const matched: any[] = allBookings.filter((b: any) => {
      const bMob = this.normalizeMobile(b?.mobile || b?.mobileNumber || '');
      return bMob === cleanMobile;
    });

    const rows: MobileSlipRow[] = matched.map((item: any): MobileSlipRow => {
      const rawTxn = String(item?.transactionId || '').trim();
      const statusRaw = String(item?.status || '').trim();
      const isRejectedOrCancelled =
        statusRaw === 'Rejected' ||
        statusRaw === 'Cancelled' ||
        rawTxn === 'FAILED' ||
        rawTxn.startsWith('FAILED:');
      const isPending = !isRejectedOrCancelled && rawTxn.startsWith('PENDING:');

      const statusLabel: MobileSlipRow['status'] = isRejectedOrCancelled
        ? statusRaw === 'Cancelled'
          ? 'Cancelled'
          : 'Rejected'
        : isPending
          ? 'Pending Verify'
          : 'Confirmed';

      const roomObj = rooms.find(
        (r: any) =>
          String(r?.roomNumber || '').trim() ===
          String(item?.roomNumber || '').trim(),
      );

      const checkInVal = item?.checkInDate || item?.checkIn;
      const checkOutVal = item?.checkOutDate || item?.checkOut;
      const nights = this.calculateNights(checkInVal, checkOutVal);

      const rowPriceMode: PriceMode =
        String(item?.priceMode || '').toUpperCase() === 'LOCKED'
          ? 'LOCKED'
          : String(item?.priceMode || '').toUpperCase() === 'MANUAL'
            ? 'MANUAL'
            : currentPriceMode;

      const listedPerNight = Number(roomObj?.price || 0);
      const computedAmount = this.resolveBookingAmount(
        item,
        rowPriceMode,
        listedPerNight,
        nights,
      );

      const slipAmount = isRejectedOrCancelled ? 0 : computedAmount;
      const perNight = nights > 0 ? Math.round(slipAmount / nights) : slipAmount;
      const bookingTimeMs = this.extractBookingTimeMs(item);
      const bookingTimeMeta = this.formatIstMeta(new Date(bookingTimeMs));

      return {
        id: item?.id,
        bookingGroupId: String(item?.bookingGroupId || '-'),
        roomNumber: String(item?.roomNumber || roomObj?.roomNumber || '-'),
        roomType:
          item?.roomType || (roomObj ? this.normalizeRoomType(roomObj) : 'AC'),
        guestName: String(item?.guestName || '-'),
        mobile: cleanMobile,
        payerRef: rawTxn.replace(/^(PENDING:|FAILED:)/, '') || '-',
        checkIn: String(checkInVal || '').slice(0, 10) || '-',
        checkOut: String(checkOutVal || '').slice(0, 10) || '-',
        nights,
        status: statusLabel,
        isRejected: isRejectedOrCancelled,
        isPending,
        isConfirmed: !isRejectedOrCancelled && !isPending,
        priceMode: rowPriceMode,
        perNight,
        listedAmount:
          listedPerNight > 0 ? listedPerNight * nights : slipAmount,
        slipAmount,
        effectiveAmount: slipAmount,
        _bookingTimeMs: bookingTimeMs,
        _bookingTimeIst: bookingTimeMeta.dateTimeDisplay,
      };
    });

    const sortedRows: MobileSlipRow[] = [...rows].sort(
      (a: MobileSlipRow, b: MobileSlipRow) =>
        Number(a._bookingTimeMs || 0) - Number(b._bookingTimeMs || 0),
    );

    const windowMs = Math.max(1, windowMinutes) * 60 * 1000;
    const slips: TimeSlipGroup[] = [];

    for (const r of sortedRows) {
      const bookingTimeMs = Number(r._bookingTimeMs || 0);
      const bookingTimeIst =
        r._bookingTimeIst ||
        this.formatIstMeta(new Date(bookingTimeMs)).dateTimeDisplay;
      const hasExplicitGroup =
        Boolean(r.bookingGroupId) && r.bookingGroupId !== '-';

      let targetSlip = slips.find((s: TimeSlipGroup) => {
        if (hasExplicitGroup && s.bookingGroupId === r.bookingGroupId) {
          return true;
        }
        if (hasExplicitGroup || s.bookingGroupId !== '-') {
          return false;
        }
        const sameStay = s.checkIn === r.checkIn && s.checkOut === r.checkOut;
        return sameStay && Math.abs(bookingTimeMs - s.bookedAtMs) <= windowMs;
      });

      if (!targetSlip) {
        const slipKey = hasExplicitGroup
          ? r.bookingGroupId
          : `TIME-${r.checkIn}-${r.checkOut}-${bookingTimeMs}`;
        targetSlip = {
          slipKey,
          bookingGroupId: r.bookingGroupId,
          bookedAtMs: bookingTimeMs,
          bookedAtIst: bookingTimeIst,
          checkIn: r.checkIn,
          checkOut: r.checkOut,
          guestName: r.guestName,
          roomsCount: 0,
          activeRoomsCount: 0,
          confirmedTotal: 0,
          pendingTotal: 0,
          slipTotal: 0,
          rows: [],
        };
        slips.push(targetSlip);
      }

      targetSlip.rows.push(r);
      targetSlip.roomsCount += 1;
      if (!r.isRejected) {
        targetSlip.activeRoomsCount += 1;
        if (r.isConfirmed) targetSlip.confirmedTotal += r.slipAmount;
        if (r.isPending) targetSlip.pendingTotal += r.slipAmount;
        targetSlip.slipTotal =
          targetSlip.confirmedTotal + targetSlip.pendingTotal;
      }
    }

    const confirmedTotal = slips.reduce((s, g) => s + g.confirmedTotal, 0);
    const pendingTotal = slips.reduce((s, g) => s + g.pendingTotal, 0);
    const totalPayable = confirmedTotal + pendingTotal;

    return {
      rows: sortedRows,
      slips,
      stayGroups: slips,
      summary: {
        totalSlips: slips.length,
        totalRoomsBooked: sortedRows.length,
        activeRoomsCount: sortedRows.filter((r) => !r.isRejected).length,
        totalListed: totalPayable,
        totalPayable,
        confirmedTotal,
        pendingTotal,
      },
    };
  }

  @Get('api/rooms-catalog')
  async getRoomsCatalog(@Query('date') date?: string) {
    const selectedDate =
      date ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: this.hotelTimeZone,
      });
    const rooms: any[] = (await this.appService.getAllRooms(selectedDate)) || [];
    const priceMode = await this.getPriceModeState();
    const showPrice = await this.getShowPriceState();

    return {
      priceMode,
      priceLocked: priceMode === 'LOCKED',
      showPrice,
      rooms: rooms.map((r: any) => ({
        id: Number(r.id),
        roomNumber: String(r.roomNumber ?? r.room_no ?? r.id),
        roomType: this.normalizeRoomType(r),
        price: Number(r.price ?? r.rate ?? r.tariff ?? 0),
        isBooked: Boolean(r.isBooked),
      })),
    };
  }

  @Get()
  @Render('index')
  async root(@Query('date') date?: string) {
    const selectedDate =
      date ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: this.hotelTimeZone,
      });

    const rooms: any[] = (await this.appService.getAllRooms(selectedDate)) || [];
    const bookings: any[] = (await this.appService.getAllBookings()) || [];
    const availableRooms = rooms.filter((r: any) => !r.isBooked);
    const availableCount = availableRooms.length;
    const bookedCount = rooms.length - availableCount;
    const showPrice = await this.getShowPriceState();
    const priceMode = await this.getPriceModeState();
    const istMeta = this.formatIstMeta();

    return {
      rooms,
      bookings,
      availableRooms,
      availableCount,
      bookedCount,
      selectedDate,
      showPrice,
      priceMode,
      priceLocked: priceMode === 'LOCKED',
      timeZone: this.hotelTimeZone,
      istMeta,
    };
  }

  @Post('book')
  async customerBookRoom(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    try {
      const rawRoomIds = body.roomIds ?? body.roomId;
      const roomIdList: number[] = (
        Array.isArray(rawRoomIds) ? rawRoomIds : rawRoomIds ? [rawRoomIds] : []
      )
        .map((id: any) => Number(id))
        .filter((id: number) => !isNaN(id) && id > 0);

      if (roomIdList.length === 0) {
        return res.send(
          `<script>alert('Please select at least one room!'); window.history.back();</script>`,
        );
      }

      const guestName = String(body.guestName || '').trim();
      if (guestName.length < 2) {
        return res.send(
          `<script>alert('Please enter the guest full name!'); window.history.back();</script>`,
        );
      }

      const guestMobile = this.normalizeMobile(
        body.mobileNumber || body.mobile,
      );
      if (!/^[0-9]{10}$/.test(guestMobile)) {
        return res.send(
          `<script>alert('Please enter a valid 10-digit guest contact mobile number!'); window.history.back();</script>`,
        );
      }

      const payerMobile = String(body.transactionId || '').trim();
      const isTenDigits = /^[0-9]{10}$/.test(payerMobile);
      const isAllZeros = /^0{10}$/.test(payerMobile);
      if (!isTenDigits || isAllZeros) {
        return res.send(
          `<script>alert('Please scan the QR code to pay and enter the 10-digit Payer UPI Mobile Number!'); window.history.back();</script>`,
        );
      }

      const checkIn = body.checkInDate || body.checkIn;
      const checkOut = body.checkOutDate || body.checkOut;

      if (!checkIn || !checkOut || checkOut <= checkIn) {
        return res.send(
          `<script>alert('Check-out date must be after the check-in date!'); window.history.back();</script>`,
        );
      }

      const purpose = String(body.purpose || 'Normal Stay').trim();
      const priceMode = await this.getPriceModeState();
      const isLocked = priceMode === 'LOCKED';
      const nights = this.calculateNights(checkIn, checkOut);

      const allRooms: any[] = (await this.appService.getAllRooms()) || [];
      const roomPriceMap = this.parseRoomPriceMap(body.roomPrices);
      const manualPerNightTotal = Number(body.manualPrice ?? body.amount ?? 0);

      const selectedRooms = roomIdList.map((rId: number) => {
        const roomObj = allRooms.find(
          (r: any) => Number(r.id) === Number(rId),
        );
        return {
          roomId: rId,
          roomNumber: String(roomObj?.roomNumber ?? rId),
          roomType: this.normalizeRoomType(roomObj),
          listedPerNight: Number(roomObj?.price || 0),
        };
      });

      if (isLocked) {
        const missingRate = selectedRooms.some((r) => r.listedPerNight <= 0);
        if (missingRate) {
          return res.send(
            `<script>alert('Price mode is locked by Admin, but one or more selected rooms have no tariff configured.'); window.history.back();</script>`,
          );
        }
      } else {
        const hasExplicitMapRates = selectedRooms.some(
          (r) =>
            (roomPriceMap[String(r.roomId)] ??
              roomPriceMap[r.roomNumber] ??
              0) > 0,
        );
        if (
          !hasExplicitMapRates &&
          (!manualPerNightTotal || manualPerNightTotal <= 0)
        ) {
          return res.send(
            `<script>alert('Please enter a valid manual price per night!'); window.history.back();</script>`,
          );
        }
      }

      const manualSplits = this.splitAmountAcrossRooms(
        manualPerNightTotal,
        selectedRooms.length,
      );

      const roomMeta = selectedRooms.map((r, idx) => {
        const explicitPerNight =
          roomPriceMap[String(r.roomId)] ?? roomPriceMap[r.roomNumber];
        const perNight = isLocked
          ? r.listedPerNight
          : explicitPerNight !== undefined && explicitPerNight > 0
            ? explicitPerNight
            : manualSplits[idx] || 0;

        return {
          ...r,
          perNight,
          total: perNight * nights,
        };
      });

      const totalAmountAllRooms = roomMeta.reduce((sum, m) => sum + m.total, 0);
      const bookingGroupId = `GRP-${Date.now()}-${guestMobile.slice(-4)}`;
      const serviceAny = this.appService as any;
      let primaryBookingId: any = bookingGroupId;

      for (const item of roomMeta) {
        let created: any = null;
        if (typeof serviceAny.bookRoomWithMeta === 'function') {
          created = await serviceAny.bookRoomWithMeta({
            roomId: item.roomId,
            guestName,
            mobile: guestMobile,
            checkIn,
            checkOut,
            totalAmount: totalAmountAllRooms,
            paymentMethod: body.paymentMethod || 'Online UPI (QR Scan)',
            transactionId: `PENDING:${payerMobile}`,
            purpose,
            bookingGroupId,
            roomAmount: item.total,
            manualAmount: !isLocked ? item.total : null,
            isManualAmount: !isLocked,
            perNightPrice: item.perNight,
            priceMode,
          });
        } else {
          created = await this.appService.bookRoom(
            item.roomId,
            guestName,
            guestMobile,
            checkIn,
            checkOut,
            totalAmountAllRooms,
            body.paymentMethod || 'Online UPI (QR Scan)',
            `PENDING:${payerMobile}`,
            purpose,
            bookingGroupId,
            item.total,
          );
        }
        if (created?.id && primaryBookingId === bookingGroupId) {
          primaryBookingId = created.id;
        }
      }

      const wa = await this.notifyAdminWhatsApp(req, {
        bookingGroupId,
        guestName,
        mobile: guestMobile,
        payerMobile,
        checkIn: String(checkIn).slice(0, 10),
        checkOut: String(checkOut).slice(0, 10),
        nights,
        priceMode,
        totalAmount: totalAmountAllRooms,
        rooms: roomMeta.map((m) => ({
          roomNumber: m.roomNumber,
          roomType: m.roomType,
          total: m.total,
        })),
        primaryBookingId,
      });

      const wantsWaRedirect =
        body.openWhatsApp === 'true' || body.openWhatsApp === true;
      if (wantsWaRedirect && !wa.sentViaApi) {
        return res.redirect(wa.waMeUrl);
      }

      return res.redirect('/#live-availability');
    } catch (error: any) {
      const safeMsg = String(error?.message || 'Booking failed').replace(
        /'/g,
        '',
      );
      return res.send(
        `<script>alert('Booking Failed: ${safeMsg}'); window.history.back();</script>`,
      );
    }
  }

  // One-Tap WhatsApp Quick Confirm (Admin verifies price in WhatsApp & taps link)
  @Get('admin/quick-confirm/:id')
  async adminQuickConfirm(
    @Param('id') id: string,
    @Query('token') token: string,
    @Query('group') group: string,
    @Res() res: Response,
  ) {
    if (!this.verifyQuickConfirmToken(id, token)) {
      return res.status(403).send('Invalid or expired WhatsApp confirm link.');
    }

    const serviceAny = this.appService as any;
    const numericId = Number(id);

    try {
      if (group && serviceAny.bookingRepo) {
        const groupRows = await serviceAny.bookingRepo.find({
          where: { bookingGroupId: group },
        });
        for (const b of groupRows || []) {
          const cleanTxn = String(b.transactionId || '')
            .replace(/^(PENDING:|FAILED:)/, '')
            .trim();
          b.transactionId = cleanTxn || 'VERIFIED-WHATSAPP';
          b.status = 'Confirmed';
          await serviceAny.bookingRepo.save(b);
        }
      } else if (typeof serviceAny.updatePaymentStatus === 'function' && numericId > 0) {
        await serviceAny.updatePaymentStatus(numericId, 'PAID');
      } else if (serviceAny.bookingRepo && numericId > 0) {
        const booking = await serviceAny.bookingRepo.findOne({
          where: { id: numericId },
        });
        if (booking) {
          const cleanTxn = String(booking.transactionId || '')
            .replace(/^(PENDING:|FAILED:)/, '')
            .trim();
          booking.transactionId = cleanTxn || 'VERIFIED-WHATSAPP';
          booking.status = 'Confirmed';
          await serviceAny.bookingRepo.save(booking);
        }
      }

      return res.send(`
        <!doctype html>
        <html>
          <head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Booking Confirmed</title></head>
          <body style="font-family:sans-serif;text-align:center;padding:40px;">
            <h2>✅ Booking Confirmed via WhatsApp</h2>
            <p>Booking / Group: <strong>${String(group || id)}</strong> ab Confirmed mark ho chuka hai.</p>
            <a href="/admin" style="display:inline-block;margin-top:16px;padding:10px 18px;background:#111;color:#fff;text-decoration:none;border-radius:6px;">Open Admin Dashboard</a>
          </body>
        </html>
      `);
    } catch (err: any) {
      return res
        .status(500)
        .send(`Quick confirm failed: ${err?.message || 'Unknown error'}`);
    }
  }

  @Get('api/my-bookings')
  async myBookings(@Query('mobile') mobile: string) {
    const cleanMobile = this.normalizeMobile(mobile);
    if (cleanMobile.length !== 10) {
      return {
        found: false,
        message: 'Please enter a valid 10-digit mobile number.',
        groups: [],
        slips: [],
        bookings: [],
        rooms: [],
        summary: {
          totalSlips: 0,
          totalRoomsBooked: 0,
          activeRoomsCount: 0,
          totalListed: 0,
          totalPayable: 0,
          confirmedTotal: 0,
          pendingTotal: 0,
        },
      };
    }

    const serviceAny = this.appService as any;
    const groups: any[] =
      typeof serviceAny.getBookingsByMobile === 'function'
        ? (await serviceAny.getBookingsByMobile(cleanMobile)) || []
        : [];

    const allBookings: any[] =
      typeof this.appService.getAllBookings === 'function'
        ? (await this.appService.getAllBookings()) || []
        : [];

    const bookings = allBookings.filter(
      (b: any) => this.normalizeMobile(b?.mobile) === cleanMobile,
    );

    const rooms: any[] = (await this.appService.getAllRooms()) || [];
    const slipData = await this.buildMobileSlipData(cleanMobile);

    return {
      found: bookings.length > 0 || groups.length > 0,
      mobile: cleanMobile,
      groups,
      slips: slipData.slips,
      stayGroups: slipData.stayGroups,
      bookings,
      rooms,
      summary: slipData.summary,
    };
  }

  @Patch('api/my-bookings/:id')
  async editMyBooking(
    @Param('id') id: string,
    @Body()
    body: {
      mobile?: string;
      guestName?: string;
      newRoomId?: number;
      roomType?: string;
      checkIn?: string;
      checkOut?: string;
      amount?: number;
      manualAmount?: number;
      status?: 'Confirmed' | 'Pending Verify' | 'Rejected' | 'Cancelled';
    },
  ) {
    try {
      const bookingId = Number(id);
      const cleanMobile = this.normalizeMobile(body?.mobile || '');
      const serviceAny = this.appService as any;

      let existingBooking: any = null;
      if (serviceAny.bookingRepo) {
        existingBooking = await serviceAny.bookingRepo.findOne({
          where: { id: bookingId },
        });
      } else if (typeof this.appService.getAllBookings === 'function') {
        const all = (await this.appService.getAllBookings()) || [];
        existingBooking = all.find((b: any) => Number(b?.id) === bookingId);
      }

      if (
        existingBooking &&
        this.isBookingAdminConfirmed(existingBooking) &&
        body.newRoomId !== undefined
      ) {
        return {
          ok: false,
          error:
            'Room change is locked because this booking is already confirmed by Admin.',
        };
      }

      const priceMode = await this.getPriceModeState();
      let resolvedRoomType = body.roomType;
      const explicitManual = Number(body.manualAmount ?? body.amount);
      const hasExplicitManual =
        !Number.isNaN(explicitManual) && explicitManual > 0;
      let resolvedAmount = hasExplicitManual ? explicitManual : body.amount;
      const resolvedRoomId = body.newRoomId ? Number(body.newRoomId) : undefined;

      if (resolvedRoomId) {
        const allRooms: any[] = (await this.appService.getAllRooms()) || [];
        const roomObj = allRooms.find(
          (r: any) => Number(r.id) === resolvedRoomId,
        );
        if (roomObj) {
          resolvedRoomType = this.normalizeRoomType(roomObj);
          const nights = this.calculateNights(
            body.checkIn || existingBooking?.checkIn,
            body.checkOut || existingBooking?.checkOut,
          );
          if (!hasExplicitManual || priceMode === 'LOCKED') {
            resolvedAmount = Number(roomObj.price || 0) * nights;
          }
        }
      }

      if (typeof serviceAny.updateBookingById === 'function') {
        const updated = await serviceAny.updateBookingById(bookingId, {
          ...body,
          roomId: resolvedRoomId,
          roomType: resolvedRoomType,
          amount: resolvedAmount,
          manualAmount: hasExplicitManual ? explicitManual : undefined,
          isManualAmount: hasExplicitManual ? true : undefined,
          mobile: cleanMobile || undefined,
        });
        return { ok: true, booking: updated };
      }

      if (serviceAny.bookingRepo) {
        const booking = existingBooking;
        if (!booking) {
          return { ok: false, error: 'Booking not found' };
        }
        if (
          cleanMobile &&
          this.normalizeMobile(booking.mobile) !== cleanMobile
        ) {
          return { ok: false, error: 'Mobile number does not match booking' };
        }

        if (body.guestName !== undefined) {
          booking.guestName = String(body.guestName).trim();
        }
        if (resolvedRoomId && 'roomId' in booking) {
          booking.roomId = resolvedRoomId;
        }
        if (resolvedRoomType !== undefined) {
          booking.roomType = String(resolvedRoomType).trim();
        }
        if (body.checkIn) {
          booking.checkIn = body.checkIn;
        }
        if (body.checkOut && 'checkOut' in booking) {
          booking.checkOut = body.checkOut;
        }
        if (hasExplicitManual) {
          booking.amount = explicitManual;
          if ('manualAmount' in booking) booking.manualAmount = explicitManual;
          if ('isManualAmount' in booking) booking.isManualAmount = true;
        } else if (
          resolvedAmount !== undefined &&
          !Number.isNaN(Number(resolvedAmount))
        ) {
          booking.amount = Number(resolvedAmount);
        }
        if (body.status) {
          booking.status = body.status;
        }

        await serviceAny.bookingRepo.save(booking);
        return { ok: true, booking };
      }

      return { ok: false, error: 'Edit service unavailable' };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Edit failed' };
    }
  }

  @Post('api/my-bookings/:id/cancel')
  async cancelMyRoom(
    @Param('id') id: string,
    @Body('mobile') mobile: string,
  ) {
    try {
      const cleanMobile = this.normalizeMobile(mobile);
      const serviceAny = this.appService as any;

      if (typeof serviceAny.customerCancelRoom === 'function') {
        const receipt = await serviceAny.customerCancelRoom(
          Number(id),
          cleanMobile,
        );
        return { ok: true, status: 'Cancelled', receipt };
      }

      return { ok: false, error: 'Cancel service unavailable' };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Cancel failed' };
    }
  }

  @Post('api/my-bookings/:id/reject')
  async rejectMyRoom(
    @Param('id') id: string,
    @Body('mobile') mobile: string,
  ) {
    try {
      const bookingId = Number(id);
      const cleanMobile = this.normalizeMobile(mobile);
      const serviceAny = this.appService as any;

      if (typeof serviceAny.updatePaymentStatus === 'function') {
        await serviceAny.updatePaymentStatus(bookingId, 'FAILED');
      } else if (serviceAny.bookingRepo) {
        const booking = await serviceAny.bookingRepo.findOne({
          where: { id: bookingId },
        });
        if (!booking) {
          return { ok: false, error: 'Booking not found' };
        }
        if (
          cleanMobile &&
          this.normalizeMobile(booking.mobile) !== cleanMobile
        ) {
          return { ok: false, error: 'Mobile number does not match booking' };
        }
        booking.status = 'Rejected';
        booking.amount = 0;
        await serviceAny.bookingRepo.save(booking);
      }

      if (
        typeof serviceAny.checkoutRoom === 'function' &&
        serviceAny.bookingRepo
      ) {
        const booking = await serviceAny.bookingRepo.findOne({
          where: { id: bookingId },
        });
        if (booking?.roomId) {
          try {
            await serviceAny.checkoutRoom(Number(booking.roomId));
          } catch {
            // Ignore if already free
          }
        }
      }

      return { ok: true, status: 'Rejected' };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Reject failed' };
    }
  }

  @Post('api/my-bookings/:id/change-room')
  async changeMyRoom(
    @Param('id') id: string,
    @Body() body: { mobile: string; newRoomId: number },
  ) {
    try {
      const bookingId = Number(id);
      const cleanMobile = this.normalizeMobile(body?.mobile);
      const newRoomId = Number(body?.newRoomId);
      const serviceAny = this.appService as any;

      let existingBooking: any = null;
      if (serviceAny.bookingRepo) {
        existingBooking = await serviceAny.bookingRepo.findOne({
          where: { id: bookingId },
        });
      } else if (typeof this.appService.getAllBookings === 'function') {
        const all = (await this.appService.getAllBookings()) || [];
        existingBooking = all.find((b: any) => Number(b?.id) === bookingId);
      }

      if (existingBooking && this.isBookingAdminConfirmed(existingBooking)) {
        return {
          ok: false,
          error:
            'Booking is already confirmed by Admin. Room change is locked.',
        };
      }

      const allRooms: any[] = (await this.appService.getAllRooms()) || [];
      const targetRoom = allRooms.find(
        (r: any) => Number(r.id) === newRoomId,
      );

      if (typeof serviceAny.customerSwapRoom !== 'function') {
        return { ok: false, error: 'Room change service unavailable' };
      }

      const receipt = await serviceAny.customerSwapRoom(
        bookingId,
        cleanMobile,
        newRoomId,
      );

      return {
        ok: true,
        roomType: targetRoom ? this.normalizeRoomType(targetRoom) : undefined,
        pricePerNight: targetRoom ? Number(targetRoom.price || 0) : undefined,
        receipt,
      };
    } catch (e: any) {
      return { ok: false, error: e?.message || 'Room change failed' };
    }
  }

  @Get('admin/login')
  @Render('admin-login')
  adminLoginPage() {
    return { error: null, message: null };
  }

  @Post('admin/login')
  async adminLogin(@Body() body: any, @Res() res: Response) {
    const admin = await this.appService.validateAdmin(
      body.username,
      body.password,
    );
    if (admin) {
      res.cookie('admin_logged_in', 'true');
      return res.redirect('/admin');
    }
    return res.render('admin-login', {
      error: 'Invalid User ID or Password!',
      message: null,
    });
  }

  @Get('admin')
  async adminDashboard(
    @Req() req: Request,
    @Res() res: Response,
    @Query('year') year?: string,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const rooms: any[] = (await this.appService.getAllRooms()) || [];
    const availableRooms = rooms.filter((r: any) => !r.isBooked);
    const totalRooms = rooms.length;
    const availableCount = availableRooms.length;
    const bookedCount = totalRooms - availableCount;
    const showPrice = await this.getShowPriceState();
    const priceMode = await this.getPriceModeState();
    const istMeta = this.formatIstMeta();

    const stats: any = (await this.appService.getDashboardStats(year)) || {};

    const seenConfirmedGroups = new Set<string>();
    const seenPendingGroups = new Set<string>();

    const mappedHistory = (stats.history || []).map((item: any) => {
      const rawTxn = String(item.transactionId || '').trim();
      const statusStr = String(item.status || '').trim();
      const isRejectedOrCancelled =
        statusStr === 'Rejected' || statusStr === 'Cancelled';
      const isPending = !isRejectedOrCancelled && rawTxn.startsWith('PENDING:');
      const isFailed =
        isRejectedOrCancelled ||
        !rawTxn ||
        rawTxn === 'FAILED' ||
        rawTxn.startsWith('FAILED:');
      const cleanTxn = rawTxn.replace(/^(PENDING:|FAILED:)/, '');

      const roomObj = rooms.find(
        (r: any) =>
          String(r.roomNumber || '').trim() ===
          String(item.roomNumber || '').trim(),
      );

      const checkInVal = item.checkInDate || item.checkIn;
      const checkOutVal = item.checkOutDate || item.checkOut;
      const nights = this.calculateNights(checkInVal, checkOutVal);
      const rowMeta = this.formatIstMeta(
        item.createdAt || item.bookingDate || checkInVal,
      );

      const rowPriceMode: PriceMode =
        String(item?.priceMode || '').toUpperCase() === 'LOCKED'
          ? 'LOCKED'
          : String(item?.priceMode || '').toUpperCase() === 'MANUAL'
            ? 'MANUAL'
            : priceMode;

      const listedPerNight = Number(roomObj?.price || 0);
      const rowNightTotal = this.resolveBookingAmount(
        item,
        rowPriceMode,
        listedPerNight,
        nights,
      );

      const isConfirmedPaid =
        !isRejectedOrCancelled &&
        !isPending &&
        !isFailed &&
        (statusStr === 'Confirmed' || statusStr === 'Paid' || !statusStr);

      const grpKey = String(item.bookingGroupId || '').trim();

      return {
        ...item,
        nights,
        priceMode: rowPriceMode,
        istDate: rowMeta.dateDisplay,
        istMonth: rowMeta.monthName,
        istYear: rowMeta.year,
        istMonthYear: rowMeta.monthYear,
        istDateTime: rowMeta.dateTimeDisplay,
        roomType:
          item.roomType || (roomObj ? this.normalizeRoomType(roomObj) : 'AC'),
        cleanTransactionId: cleanTxn === 'FAILED' ? '' : cleanTxn,
        isPending,
        isFailed,
        isPaid: isConfirmedPaid,
        amount: isRejectedOrCancelled ? 0 : rowNightTotal,
        displayAmount: isRejectedOrCancelled ? 0 : rowNightTotal,
        _groupKey: grpKey || `SINGLE-${item.id}`,
        _usePerRowNightTotal:
          listedPerNight > 0 ||
          Number(item.roomAmount || 0) > 0 ||
          Number(item.manualAmount || 0) > 0,
      };
    });

    const sumByBucket = (rows: any[], seenSet: Set<string>) =>
      rows.reduce((sum: number, item: any) => {
        if (item._usePerRowNightTotal) {
          return sum + Number(item.displayAmount || 0);
        }
        if (item.bookingGroupId) {
          if (seenSet.has(item._groupKey)) return sum;
          seenSet.add(item._groupKey);
        }
        return sum + Number(item.displayAmount || 0);
      }, 0);

    const paymentTotalRevenue = sumByBucket(
      mappedHistory.filter((item: any) => item.isPaid),
      seenConfirmedGroups,
    );

    const pendingPaymentRevenue = sumByBucket(
      mappedHistory.filter((item: any) => item.isPending),
      seenPendingGroups,
    );

    const currentIstYear = Number(istMeta.year) || 2027;
    const maxSupportedYear = 2050;
    const dbYears: string[] = (stats.yearsList || [])
      .map((y: any) => String(y).trim())
      .filter((y: string) => /^\d{4}$/.test(y));

    const futureAndCurrentYears: string[] = [];
    for (let yr = maxSupportedYear; yr >= currentIstYear; yr--) {
      futureAndCurrentYears.push(String(yr));
    }

    const mergedYearsList = Array.from(
      new Set([...futureAndCurrentYears, ...dbYears]),
    ).sort((a, b) => Number(b) - Number(a));

    return res.render('admin-dashboard', {
      rooms,
      availableRooms,
      totalRooms,
      availableCount,
      bookedCount,
      history: mappedHistory,
      totalEarning: paymentTotalRevenue,
      pendingEarning: pendingPaymentRevenue,
      yearsList: mergedYearsList,
      selectedYear: stats.selectedYear || 'all',
      showPrice,
      priceMode,
      priceLocked: priceMode === 'LOCKED',
      timeZone: this.hotelTimeZone,
      istMeta,
      dashboardIstLabel: istMeta.dateTimeDisplay,
    });
  }

  @Post('admin/toggle-price')
  async adminToggleRoomPrice(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const serviceAny = this.appService as any;

    if (body.priceMode !== undefined) {
      const requestedMode: PriceMode =
        String(body.priceMode).toUpperCase() === 'LOCKED'
          ? 'LOCKED'
          : 'MANUAL';
      this.priceModeFlag = requestedMode;
      if (typeof serviceAny.setPriceMode === 'function') {
        await serviceAny.setPriceMode(requestedMode);
      }
    }

    if (body.showPrice !== undefined) {
      const isVisible =
        body.showPrice === 'on' ||
        body.showPrice === 'true' ||
        body.showPrice === true;
      this.showRoomPriceFlag = isVisible;
      if (typeof serviceAny.setShowRoomPrice === 'function') {
        await serviceAny.setShowRoomPrice(isVisible);
      }
    }

    return res.redirect('/admin');
  }

  @Post('admin/update-room/:id')
  async adminUpdateRoom(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const roomId = Number(id);
    const serviceAny = this.appService as any;

    if (typeof serviceAny.updateRoomDetails === 'function') {
      await serviceAny.updateRoomDetails(
        roomId,
        String(body.roomNumber || '').trim(),
        String(body.type || 'AC').trim(),
        Number(body.price) || 0,
      );
    } else if (serviceAny.roomRepo) {
      const room = await serviceAny.roomRepo.findOne({ where: { id: roomId } });
      if (room) {
        if (body.roomNumber) room.roomNumber = String(body.roomNumber).trim();
        if (body.type) {
          if ('type' in room) room.type = String(body.type).trim();
          if ('roomType' in room) room.roomType = String(body.type).trim();
        }
        if (body.price) room.price = Number(body.price);
        await serviceAny.roomRepo.save(room);
      }
    }

    return res.redirect('/admin');
  }

  @Post('admin/mark-paid/:id')
  async adminMarkPaid(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const bookingId = Number(id);
    const serviceAny = this.appService as any;

    if (typeof serviceAny.updatePaymentStatus === 'function') {
      await serviceAny.updatePaymentStatus(bookingId, 'PAID');
    } else if (serviceAny.bookingRepo) {
      const booking = await serviceAny.bookingRepo.findOne({
        where: { id: bookingId },
      });
      if (booking) {
        const cleanTxn = String(booking.transactionId || '')
          .replace(/^(PENDING:|FAILED:)/, '')
          .trim();
        booking.transactionId = cleanTxn || 'VERIFIED-CASH';
        booking.status = 'Confirmed';
        await serviceAny.bookingRepo.save(booking);
      }
    }

    return res.redirect('/admin');
  }

  @Post('admin/mark-failed/:id')
  async adminMarkFailed(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const bookingId = Number(id);
    const serviceAny = this.appService as any;

    if (typeof serviceAny.updatePaymentStatus === 'function') {
      await serviceAny.updatePaymentStatus(bookingId, 'FAILED');
    } else if (serviceAny.bookingRepo) {
      const booking = await serviceAny.bookingRepo.findOne({
        where: { id: bookingId },
      });
      if (booking) {
        const cleanTxn = String(booking.transactionId || '')
          .replace(/^(PENDING:|FAILED:)/, '')
          .trim();
        booking.transactionId = cleanTxn ? `FAILED:${cleanTxn}` : 'FAILED';
        booking.status = 'Rejected';
        booking.amount = 0;
        await serviceAny.bookingRepo.save(booking);
      }
    }

    return res.redirect('/admin');
  }

  @Get('admin/receipt/:id')
  async adminReceipt(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    try {
      const serviceAny = this.appService as any;
      const data =
        typeof serviceAny.getReceiptData === 'function'
          ? await serviceAny.getReceiptData(Number(id))
          : null;

      if (!data) {
        return res.status(404).send('Receipt not found');
      }

      const acceptsJson = String(req.headers?.accept || '').includes(
        'application/json',
      );
      if (acceptsJson) {
        return res.json(data);
      }

      const nights = this.calculateNights(
        data.booking?.checkIn,
        data.booking?.checkOut,
      );
      const istMeta = this.formatIstMeta();
      const priceMode = await this.getPriceModeState();

      return res.render('receipt', {
        hotelName: 'Hotel Galaxy Palace & Rest House',
        hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
        booking: data.booking,
        rooms: data.rooms,
        nights,
        priceMode,
        totalAmount: data.totalAmount,
        mobileFriendly: true,
        backUrl: '/admin',
        timeZone: this.hotelTimeZone,
        istDate: istMeta.dateDisplay,
        istMonthYear: istMeta.monthYear,
      });
    } catch (error: any) {
      return res.status(404).send(error?.message || 'Receipt not found');
    }
  }

  @Get('receipt/:id')
  async publicReceipt(
    @Param('id') id: string,
    @Query('slipKey') slipKey: string,
    @Res() res: Response,
  ) {
    try {
      const serviceAny = this.appService as any;
      const data =
        typeof serviceAny.getReceiptData === 'function'
          ? await serviceAny.getReceiptData(Number(id))
          : null;

      if (!data) {
        return res.status(404).json({ error: 'Receipt not found' });
      }

      const bookingMobile = this.normalizeMobile(data.booking?.mobile || '');
      const slipData = bookingMobile
        ? await this.buildMobileSlipData(bookingMobile)
        : null;

      const matchingSlip =
        slipData?.slips.find((s: TimeSlipGroup) =>
          slipKey
            ? s.slipKey === slipKey
            : s.rows.some((r: MobileSlipRow) => Number(r.id) === Number(id)),
        ) || null;

      const istMeta = this.formatIstMeta();
      return res.json({
        ...data,
        hotelName: 'Hotel Galaxy Palace & Rest House',
        hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
        nights: this.calculateNights(
          data.booking?.checkIn,
          data.booking?.checkOut,
        ),
        slipKey: matchingSlip?.slipKey ?? null,
        slipBookedAtIst: matchingSlip?.bookedAtIst ?? null,
        slipTotal: matchingSlip?.slipTotal ?? data.totalAmount,
        slips: slipData?.slips ?? [],
        summary: slipData?.summary,
        timeZone: this.hotelTimeZone,
        istMeta,
      });
    } catch (error: any) {
      return res.status(404).json({ error: error?.message || 'Not found' });
    }
  }

  @Get('receipt/:id/view')
  async publicReceiptView(
    @Param('id') id: string,
    @Query('mobile') mobile: string,
    @Query('slipKey') slipKey: string,
    @Query('allSlips') allSlips: string,
    @Res() res: Response,
  ) {
    const cleanMobile = this.normalizeMobile(mobile || '');
    const serviceAny = this.appService as any;

    try {
      let data =
        typeof serviceAny.getReceiptData === 'function'
          ? await serviceAny.getReceiptData(Number(id))
          : null;

      if (
        !data &&
        cleanMobile &&
        typeof serviceAny.getBookingsByMobile === 'function'
      ) {
        const groups: any[] =
          (await serviceAny.getBookingsByMobile(cleanMobile)) || [];
        const grp =
          groups.find((g: any) =>
            (g.rooms || []).some((r: any) => Number(r.id) === Number(id)),
          ) || groups[0];

        if (grp) {
          data = {
            booking: grp.booking,
            rooms: grp.rooms,
            totalAmount: grp.totalAmount,
          };
        }
      }

      if (!data) {
        return res.status(404).send('Receipt not found');
      }

      const bookingMobile = this.normalizeMobile(data.booking?.mobile || '');
      if (cleanMobile && bookingMobile && cleanMobile !== bookingMobile) {
        return res.status(403).send('Mobile number does not match receipt');
      }

      const istMeta = this.formatIstMeta();
      const targetMobile = cleanMobile || bookingMobile;

      if (targetMobile) {
        const slipData = await this.buildMobileSlipData(targetMobile);
        const activeSlip =
          slipData.slips.find((s: TimeSlipGroup) =>
            slipKey
              ? s.slipKey === slipKey
              : s.rows.some((r: MobileSlipRow) => Number(r.id) === Number(id)),
          ) || slipData.slips[0];

        if (activeSlip) {
          const firstRow = activeSlip.rows[0];
          return res.render('receipt', {
            hotelName: 'Hotel Galaxy Palace & Rest House',
            hotelAddress:
              'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
            booking: {
              ...data.booking,
              mobile: targetMobile,
              bookingGroupId: activeSlip.bookingGroupId,
              bookedAtIst: activeSlip.bookedAtIst,
              priceMode: firstRow?.priceMode || 'MANUAL',
              purpose:
                allSlips === 'true'
                  ? 'All Time-Slot Slips'
                  : `Time-Slot Slip (${activeSlip.bookedAtIst})`,
            },
            rooms: activeSlip.rows,
            slips: slipData.slips,
            stayGroups: slipData.stayGroups,
            activeSlip,
            nights: firstRow?.nights ?? 1,
            totalAmount: activeSlip.slipTotal,
            backUrl: '/',
            timeZone: this.hotelTimeZone,
            istDate: istMeta.dateDisplay,
            istMonthYear: istMeta.monthYear,
            isConsolidatedSlip: activeSlip.rows.length > 1,
            showAllSlips: allSlips === 'true',
            summary: slipData.summary,
          });
        }
      }

      const nights = this.calculateNights(
        data.booking?.checkIn,
        data.booking?.checkOut,
      );

      return res.render('receipt', {
        hotelName: 'Hotel Galaxy Palace & Rest House',
        hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
        booking: data.booking,
        rooms: data.rooms,
        nights,
        totalAmount: data.totalAmount,
        backUrl: '/',
        timeZone: this.hotelTimeZone,
        istDate: istMeta.dateDisplay,
        istMonthYear: istMeta.monthYear,
      });
    } catch (error: any) {
      return res.status(404).send(error?.message || 'Receipt not found');
    }
  }

  @Get('admin/mobile-slip')
  async adminMobileSlip(
    @Query('mobile') mobile: string,
    @Query('slipKey') slipKey: string,
    @Query('bookingId') bookingId: string,
    @Query('allSlips') allSlips: string,
    @Query('format') format: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const cleanMobile = this.normalizeMobile(mobile || '');
    if (cleanMobile.length !== 10) {
      return res.status(400).json({
        ok: false,
        error: 'Please enter a valid 10-digit booking mobile number.',
      });
    }

    const slipData = await this.buildMobileSlipData(cleanMobile);
    const istMeta = this.formatIstMeta();

    if (format === 'json') {
      return res.json({
        ok: true,
        mobile: cleanMobile,
        generatedAt: istMeta.dateTimeDisplay,
        count: slipData.rows.length,
        rows: slipData.rows,
        slips: slipData.slips,
        stayGroups: slipData.stayGroups,
        summary: slipData.summary,
      });
    }

    const targetId = Number(bookingId || 0);
    const activeSlip =
      slipData.slips.find((s: TimeSlipGroup) =>
        slipKey
          ? s.slipKey === slipKey
          : targetId > 0
            ? s.rows.some((r: MobileSlipRow) => Number(r.id) === targetId)
            : false,
      ) || slipData.slips[0];

    const renderRows =
      allSlips === 'true' ? slipData.rows : activeSlip?.rows || [];
    const renderTotal =
      allSlips === 'true'
        ? slipData.summary.totalPayable
        : (activeSlip?.slipTotal ?? 0);

    const firstRow = renderRows[0];
    const bookingPayload = firstRow
      ? {
          id: firstRow.id,
          bookingGroupId: activeSlip?.bookingGroupId || firstRow.bookingGroupId,
          bookedAtIst: activeSlip?.bookedAtIst || istMeta.dateTimeDisplay,
          guestName: firstRow.guestName,
          mobile: firstRow.mobile,
          checkIn: firstRow.checkIn,
          checkOut: firstRow.checkOut,
          priceMode: firstRow.priceMode,
          purpose:
            allSlips === 'true'
              ? 'All Time-Slot Bookings'
              : `Time-Slot Slip (${activeSlip?.bookedAtIst || ''})`,
          paymentMethod: 'Time-Grouped Multi-Room Slip',
          transactionId: firstRow.payerRef,
        }
      : {
          id: 'ALL',
          bookingGroupId: '-',
          bookedAtIst: istMeta.dateTimeDisplay,
          guestName: 'Guest',
          mobile: cleanMobile,
          checkIn: '-',
          checkOut: '-',
          priceMode: await this.getPriceModeState(),
          purpose: 'Mobile Slip',
          paymentMethod: 'Time-Grouped Multi-Room Slip',
          transactionId: '-',
        };

    return res.render('receipt', {
      hotelName: 'Hotel Galaxy Palace & Rest House',
      hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
      booking: bookingPayload,
      rooms: renderRows,
      slips: slipData.slips,
      stayGroups: slipData.stayGroups,
      activeSlip,
      nights: firstRow?.nights ?? 1,
      totalAmount: renderTotal,
      backUrl: '/admin',
      timeZone: this.hotelTimeZone,
      istDate: istMeta.dateDisplay,
      istMonthYear: istMeta.monthYear,
      isConsolidatedSlip: renderRows.length > 1,
      showAllSlips: allSlips === 'true',
      summary: slipData.summary,
    });
  }

  @Get('bookings')
  async viewBookingRecords(@Req() req: Request, @Res() res: Response) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const bookings = await this.appService.getAllBookings();
    return res.render('bookings', { bookings });
  }

  @Post('admin/book')
  async adminBookRoom(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    try {
      const rawRoomIds = body.roomIds ?? body.roomId;
      const roomIdList: number[] = (
        Array.isArray(rawRoomIds) ? rawRoomIds : rawRoomIds ? [rawRoomIds] : []
      )
        .map((id: any) => Number(id))
        .filter((id: number) => !isNaN(id) && id > 0);

      if (roomIdList.length === 0) {
        return res.send(
          `<script>alert('Please select at least one valid room!'); window.history.back();</script>`,
        );
      }

      const guestMobile = this.normalizeMobile(
        body.mobileNumber || body.mobile,
      );
      const txnRef = String(body.transactionId || '').trim();
      const purpose = String(body.purpose || 'Normal Stay').trim();
      const checkIn = body.checkInDate || body.checkIn;
      const checkOut = body.checkOutDate || body.checkOut;
      const nights = this.calculateNights(checkIn, checkOut);
      const priceMode = await this.getPriceModeState();

      const allRooms: any[] = (await this.appService.getAllRooms()) || [];
      const bookingGroupId = `GRP-${Date.now()}-${guestMobile.slice(-4)}`;

      const manualTotal = Number(body.amount) || 0;
      const roomAmounts = roomIdList.map((rId: number) => {
        const roomObj = allRooms.find(
          (r: any) => Number(r.id) === Number(rId),
        );
        return Number(roomObj?.price || 0) * nights;
      });
      const listedSum = roomAmounts.reduce((a, b) => a + b, 0);

      const finalRoomAmounts =
        priceMode === 'LOCKED' || (listedSum > 0 && manualTotal <= 0)
          ? roomAmounts
          : this.splitAmountAcrossRooms(manualTotal, roomIdList.length);

      const totalAmount = finalRoomAmounts.reduce((a, b) => a + b, 0);
      const serviceAny = this.appService as any;

      for (let i = 0; i < roomIdList.length; i++) {
        const rId = roomIdList[i];
        const singleRoomTotal = finalRoomAmounts[i];

        if (typeof serviceAny.bookRoomWithMeta === 'function') {
          await serviceAny.bookRoomWithMeta({
            roomId: rId,
            guestName: String(body.guestName || '').trim(),
            mobile: guestMobile,
            checkIn,
            checkOut,
            totalAmount,
            paymentMethod: body.paymentMethod || 'Reception Desk',
            transactionId: txnRef,
            purpose,
            bookingGroupId,
            roomAmount: singleRoomTotal,
            manualAmount: priceMode === 'MANUAL' ? singleRoomTotal : null,
            isManualAmount: priceMode === 'MANUAL',
            perNightPrice:
              nights > 0
                ? Math.round(singleRoomTotal / nights)
                : singleRoomTotal,
            priceMode,
          });
        } else {
          await this.appService.bookRoom(
            rId,
            String(body.guestName || '').trim(),
            guestMobile,
            checkIn,
            checkOut,
            totalAmount,
            body.paymentMethod || 'Reception Desk',
            txnRef,
            purpose,
            bookingGroupId,
            singleRoomTotal,
          );
        }
      }

      return res.redirect('/admin');
    } catch (error: any) {
      const safeMsg = String(error?.message || 'Booking failed').replace(
        /'/g,
        '',
      );
      return res.send(
        `<script>alert('Booking Failed: ${safeMsg}'); window.history.back();</script>`,
      );
    }
  }

  @Post('admin/checkout/:id')
  async adminCheckout(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const roomId = Number(id);
    const serviceAny = this.appService as any;

    try {
      if (typeof serviceAny.checkoutRoom === 'function') {
        await serviceAny.checkoutRoom(roomId);
      }
    } catch {
      // Ignore if checkoutRoom throws when booking row is missing
    }

    try {
      if (serviceAny.roomRepo) {
        const room = await serviceAny.roomRepo.findOne({
          where: { id: roomId },
        });
        if (room) {
          if ('isBooked' in room) room.isBooked = false;
          if ('guestName' in room) room.guestName = null;
          if ('mobileNumber' in room) room.mobileNumber = null;
          if ('mobile' in room) room.mobile = null;
          if ('checkInDate' in room) room.checkInDate = null;
          if ('checkOutDate' in room) room.checkOutDate = null;
          if ('transactionId' in room) room.transactionId = null;
          await serviceAny.roomRepo.save(room);
        }
      }
    } catch (err) {
      console.error('Room reset error:', err);
    }

    return res.redirect('/admin');
  }

  @Post('admin/delete-booking/:id')
  async adminDeleteBooking(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    await this.appService.deleteBooking(Number(id));
    return res.redirect('/admin');
  }

  @Get('admin/forgot-password')
  @Render('forgot-password')
  forgotPasswordPage() {
    return { error: null, message: null, email: '' };
  }

  @Post('admin/send-otp')
  async sendOtp(@Body() body: any, @Res() res: Response) {
    const sent = await this.appService.sendPasswordOtp(body.email);
    if (sent) {
      return res.render('forgot-password', {
        email: body.email,
        message: 'A 6-digit OTP has been sent to your registered email.',
        error: null,
      });
    }
    return res.render('forgot-password', {
      email: '',
      message: null,
      error: 'This Email ID is not registered!',
    });
  }

  @Post('admin/reset-password')
  async resetPassword(@Body() body: any, @Res() res: Response) {
    const success = await this.appService.verifyOtpAndResetPassword(
      body.email,
      body.otp,
      body.newPassword,
    );
    if (success) {
      return res.render('admin-login', {
        error: null,
        message: 'Password updated! Please login with your new password.',
      });
    }
    return res.render('forgot-password', {
      email: body.email,
      message: null,
      error: 'Invalid or expired OTP!',
    });
  }

  @Get('admin/logout')
  adminLogout(@Res() res: Response) {
    res.clearCookie('admin_logged_in');
    return res.redirect('/admin/login');
  }

  @Post('api/hotel-chat')
  async hotelAiChat(@Body('message') message: string) {
    const userMsg = (message || '').trim();
    if (!userMsg) {
      return {
        reply: 'Please ask a question about Hotel Galaxy Palace & Rest House.',
      };
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return {
        reply: '⚠️ Error: GEMINI_API_KEY is not configured in the .env file!',
      };
    }

    const hotelContext = `
      You are the official AI Receptionist for "Hotel Galaxy Palace & Rest House", located on Station Road, Sultanganj, Bhagalpur, Bihar.
- Total Rooms: 18 well-maintained rooms (9 AC rooms and 9 Non-AC rooms) plus Party & Function Hall facilities for birthdays, engagements, and family events.
- Facilities: Attached washrooms, 24x7 power backup, RO drinking water, parking space, and 24x7 front-desk assistance.
- Location Advantage: 2 minutes from Sultanganj Railway Station, very close to Ajgaibinath Temple and Ganga Ghat.
- Check-in Time: 12:00 PM | Check-out Time: 11:00 AM.
- Mandatory ID: Original government photo ID (Voter ID, Driving License, or Passport) is required for all adult guests at check-in (PAN card not accepted).
- Booking & Payment: Guests can check live availability on the website calendar, book instantly online for Normal Stay or Party/Function, pay via UPI QR using their 10-digit payer mobile number, and download their official booking slip.
- Cancellation Policy: 100% refund if cancelled 48+ hours before check-in; 50% refund between 24-48 hours; no refund within 24 hours.
      Instructions: Reply politely, concisely (in 2-4 short sentences), and accurately in the same language the user asks in (English, Hindi, or Hinglish).
    `;

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [{ text: `${hotelContext}\n\nGuest Question: ${userMsg}` }],
              },
            ],
          }),
        },
      );

      const data: any = await response.json();

      if (!response.ok) {
        return {
          reply: `⚠️ Google API Error: ${data?.error?.message || 'Check API Key'}`,
        };
      }

      const aiReply =
        data?.candidates?.[0]?.content?.parts?.[0]?.text ||
        'Hotel Galaxy Palace (Station Road, Sultanganj) offers 18 AC & Non-AC rooms near Sultanganj Station.';

      return { reply: aiReply };
    } catch (error: any) {
      return {
        reply: `⚠️ Connection Error: ${error.message}`,
      };
    }
  }
}
