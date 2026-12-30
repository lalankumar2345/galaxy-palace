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
import { AppService } from './app.service';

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
  listedAmount: number;
  slipAmount: number;
}

@Controller()
export class AppController {
  private showRoomPriceFlag = true;
  private readonly hotelTimeZone = 'Asia/Kolkata';

  constructor(private readonly appService: AppService) {}

  private normalizeMobile(raw: string): string {
    return String(raw || '').replace(/\D/g, '').slice(-10);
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

  // 0. Rooms Catalog for Auto-Filling AC/Non-AC & Price in Modals
  @Get('api/rooms-catalog')
  async getRoomsCatalog(@Query('date') date?: string) {
    const selectedDate =
      date ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: this.hotelTimeZone,
      });
    const rooms: any[] = await this.appService.getAllRooms(selectedDate);
    return (rooms || []).map((r: any) => ({
      id: Number(r.id),
      roomNumber: String(r.roomNumber ?? r.room_no ?? r.id),
      roomType: this.normalizeRoomType(r),
      price: Number(r.price ?? r.rate ?? r.tariff ?? 0),
      isBooked: Boolean(r.isBooked),
    }));
  }

  // 1. Main Website Homepage (For Customers)
  @Get()
  @Render('index')
  async root(@Query('date') date?: string) {
    const selectedDate =
      date ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: this.hotelTimeZone,
      });

    const rooms = await this.appService.getAllRooms(selectedDate);
    const bookings = await this.appService.getAllBookings();
    const availableRooms = rooms.filter((r: any) => !r.isBooked);
    const availableCount = availableRooms.length;
    const bookedCount = rooms.length - availableCount;
    const showPrice = await this.getShowPriceState();
    const istMeta = this.formatIstMeta();

    return {
      rooms,
      bookings,
      availableRooms,
      availableCount,
      bookedCount,
      selectedDate,
      showPrice,
      timeZone: this.hotelTimeZone,
      istMeta,
    };
  }

  // 2. Customer Online Room Booking (Auto Per-Room Listed Price & Type * Nights)
  @Post('book')
  async customerBookRoom(@Body() body: any, @Res() res: Response) {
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
      const showPrice = await this.getShowPriceState();
      const nights = this.calculateNights(checkIn, checkOut);

      const allRooms: any[] = await this.appService.getAllRooms();
      const manualPerNight = Number(body.manualPrice || 0);

      if (!showPrice && (!manualPerNight || manualPerNight <= 0)) {
        return res.send(
          `<script>alert('Please enter a valid manual price per night!'); window.history.back();</script>`,
        );
      }

      const bookingGroupId = `GRP-${Date.now()}-${guestMobile.slice(-4)}`;

      const roomMeta = roomIdList.map((rId: number) => {
        const roomObj = allRooms.find(
          (r: any) => Number(r.id) === Number(rId),
        );
        const roomType = this.normalizeRoomType(roomObj);
        const perNight = !showPrice
          ? manualPerNight
          : Number(roomObj?.price || 0);
        return {
          roomId: rId,
          roomType,
          perNight,
          total: perNight * nights,
        };
      });

      const totalAmountAllRooms = roomMeta.reduce((sum, m) => sum + m.total, 0);

      for (const item of roomMeta) {
        await this.appService.bookRoom(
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

  // 2B. Public Self-Service: Lookup ALL Bookings & Rooms by Mobile
  @Get('api/my-bookings')
  async myBookings(@Query('mobile') mobile: string) {
    const cleanMobile = this.normalizeMobile(mobile);
    if (cleanMobile.length !== 10) {
      return {
        found: false,
        message: 'Please enter a valid 10-digit mobile number.',
        groups: [],
        bookings: [],
        rooms: [],
      };
    }

    const serviceAny = this.appService as any;
    const groups =
      typeof serviceAny.getBookingsByMobile === 'function'
        ? await serviceAny.getBookingsByMobile(cleanMobile)
        : [];

    const allBookings =
      typeof this.appService.getAllBookings === 'function'
        ? await this.appService.getAllBookings()
        : [];

    const bookings = (allBookings || []).filter(
      (b: any) => this.normalizeMobile(b.mobile) === cleanMobile,
    );

    const rooms = await this.appService.getAllRooms();

    return {
      found:
        bookings.length > 0 || (Array.isArray(groups) && groups.length > 0),
      mobile: cleanMobile,
      groups,
      bookings,
      rooms,
    };
  }

  // 2B-2. Edit / Correct a Booking (Auto-sync AC/Non-AC & Price when newRoomId is provided)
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
      status?: 'Confirmed' | 'Pending Verify' | 'Rejected' | 'Cancelled';
    },
  ) {
    try {
      const bookingId = Number(id);
      const cleanMobile = this.normalizeMobile(body?.mobile || '');
      const serviceAny = this.appService as any;

      let resolvedRoomType = body.roomType;
      let resolvedAmount = body.amount;
      const resolvedRoomId = body.newRoomId ? Number(body.newRoomId) : undefined;

      if (resolvedRoomId) {
        const allRooms: any[] = await this.appService.getAllRooms();
        const roomObj = allRooms.find(
          (r: any) => Number(r.id) === resolvedRoomId,
        );
        if (roomObj) {
          resolvedRoomType = this.normalizeRoomType(roomObj);
          const nights = this.calculateNights(body.checkIn, body.checkOut);
          resolvedAmount = Number(roomObj.price || 0) * nights;
        }
      }

      if (typeof serviceAny.updateBookingById === 'function') {
        const updated = await serviceAny.updateBookingById(bookingId, {
          ...body,
          roomId: resolvedRoomId,
          roomType: resolvedRoomType,
          amount: resolvedAmount,
          mobile: cleanMobile || undefined,
        });
        return { ok: true, booking: updated };
      }

      if (serviceAny.bookingRepo) {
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
        if (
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

  // 2C. Public Self-Service: Cancel a Room & Release Room Availability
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

  // 2C-2. Public Self-Service: Reject a Booking & Release Room Availability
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

  // 2D. Public Self-Service: Swap / Change Room & Recalculate Slip
  @Post('api/my-bookings/:id/change-room')
  async changeMyRoom(
    @Param('id') id: string,
    @Body() body: { mobile: string; newRoomId: number },
  ) {
    try {
      const cleanMobile = this.normalizeMobile(body?.mobile);
      const newRoomId = Number(body?.newRoomId);
      const allRooms: any[] = await this.appService.getAllRooms();
      const targetRoom = allRooms.find(
        (r: any) => Number(r.id) === newRoomId,
      );

      const serviceAny = this.appService as any;
      if (typeof serviceAny.customerSwapRoom !== 'function') {
        return { ok: false, error: 'Room change service unavailable' };
      }

      const receipt = await serviceAny.customerSwapRoom(
        Number(id),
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

  // 3. Show Admin Login Page
  @Get('admin/login')
  @Render('admin-login')
  adminLoginPage() {
    return { error: null, message: null };
  }

  // 4. Verify Admin Login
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

  // 5. Show Admin Dashboard (IST Timezone + Years up to 2050 + Every-Night Revenue)
  @Get('admin')
  async adminDashboard(
    @Req() req: Request,
    @Res() res: Response,
    @Query('year') year?: string,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const rooms = await this.appService.getAllRooms();
    const availableRooms = rooms.filter((r: any) => !r.isBooked);
    const totalRooms = rooms.length;
    const availableCount = availableRooms.length;
    const bookedCount = totalRooms - availableCount;
    const showPrice = await this.getShowPriceState();
    const istMeta = this.formatIstMeta();

    const stats = await this.appService.getDashboardStats(year);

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

      const listedPerNight = Number(roomObj?.price || 0);
      const storedRoomAmt = Number(item.roomAmount || 0);
      const storedRawAmt = Number(item.amount || 0);

      const rowNightTotal =
        listedPerNight > 0
          ? listedPerNight * nights
          : storedRoomAmt > 0
            ? storedRoomAmt
            : storedRawAmt;

      const isConfirmedPaid =
        !isRejectedOrCancelled &&
        !isPending &&
        !isFailed &&
        (statusStr === 'Confirmed' || statusStr === 'Paid' || !statusStr);

      const grpKey = String(item.bookingGroupId || '').trim();

      return {
        ...item,
        nights,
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
        _usePerRowNightTotal: listedPerNight > 0 || storedRoomAmt > 0,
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

    const currentIstYear = Number(istMeta.year) || 2026;
    const maxSupportedYear = 2050;
    const dbYears = (stats.yearsList || [])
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
      timeZone: this.hotelTimeZone,
      istMeta,
      dashboardIstLabel: istMeta.dateTimeDisplay,
    });
  }

  // 5A. Toggle Show/Hide Room Price on Customer Booking Form
  @Post('admin/toggle-price')
  async adminToggleRoomPrice(
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const isVisible =
      body.showPrice === 'on' ||
      body.showPrice === 'true' ||
      body.showPrice === true;

    this.showRoomPriceFlag = isVisible;

    const serviceAny = this.appService as any;
    if (typeof serviceAny.setShowRoomPrice === 'function') {
      await serviceAny.setShowRoomPrice(isVisible);
    }

    return res.redirect('/admin');
  }

  // 5A-2. Update Room Number, Type & Price from Admin Dashboard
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

  // 5B. Admin Verify Payment: Mark as PAID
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

  // 5C. Admin Verify Payment: Mark as FAILED / REJECTED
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

  // 5C-2. Receipt / Slip (JSON for modal, Mobile-Friendly HTML for print/PDF)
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

      return res.render('receipt', {
        hotelName: 'Hotel Galaxy Palace & Rest House',
        hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
        booking: data.booking,
        rooms: data.rooms,
        nights,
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

  // 5C-3. Public / Printable Slip JSON Endpoint (for Customer Slip Recalculation)
  @Get('receipt/:id')
  async publicReceipt(@Param('id') id: string, @Res() res: Response) {
    try {
      const serviceAny = this.appService as any;
      const data =
        typeof serviceAny.getReceiptData === 'function'
          ? await serviceAny.getReceiptData(Number(id))
          : null;

      if (!data) {
        return res.status(404).json({ error: 'Receipt not found' });
      }
      const istMeta = this.formatIstMeta();
      return res.json({
        ...data,
        hotelName: 'Hotel Galaxy Palace & Rest House',
        hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
        nights: this.calculateNights(
          data.booking?.checkIn,
          data.booking?.checkOut,
        ),
        timeZone: this.hotelTimeZone,
        istMeta,
      });
    } catch (error: any) {
      return res.status(404).json({ error: error?.message || 'Not found' });
    }
  }

  // 5C-4. Public A4 Printable Slip Page (receipt.hbs)
  @Get('receipt/:id/view')
  async publicReceiptView(
    @Param('id') id: string,
    @Query('mobile') mobile: string,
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
        const groups = await serviceAny.getBookingsByMobile(cleanMobile);
        const grp =
          (groups || []).find((g: any) =>
            (g.rooms || []).some((r: any) => Number(r.id) === Number(id)),
          ) || (groups || [])[0];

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

      const nights = this.calculateNights(
        data.booking?.checkIn,
        data.booking?.checkOut,
      );
      const istMeta = this.formatIstMeta();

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

  // 5C-5. Admin Consolidated Mobile Slip (All Rooms Status-Wise Table for Print/PDF)
  @Get('admin/mobile-slip')
  async adminMobileSlip(
    @Query('mobile') mobile: string,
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

    const rooms = await this.appService.getAllRooms();
    const allBookings = await this.appService.getAllBookings();

    const matched = (allBookings || []).filter((b: any) => {
      const bMob = this.normalizeMobile(b.mobile || b.mobileNumber || '');
      return bMob === cleanMobile;
    });

    const rows: MobileSlipRow[] = matched.map((item: any) => {
      const rawTxn = String(item.transactionId || '').trim();
      const statusRaw = String(item.status || '').trim();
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
          String(r.roomNumber || '').trim() ===
          String(item.roomNumber || '').trim(),
      );

      const checkInVal = item.checkInDate || item.checkIn;
      const checkOutVal = item.checkOutDate || item.checkOut;
      const nights = this.calculateNights(checkInVal, checkOutVal);
      const listedPerNight = Number(roomObj?.price || 0);
      const listedAmount =
        listedPerNight > 0
          ? listedPerNight * nights
          : Number(item.roomAmount || item.amount || 0);
      const slipAmount = isRejectedOrCancelled ? 0 : listedAmount;

      return {
        id: item.id,
        bookingGroupId: item.bookingGroupId || '-',
        roomNumber: String(item.roomNumber || roomObj?.roomNumber || '-'),
        roomType:
          item.roomType || (roomObj ? this.normalizeRoomType(roomObj) : 'AC'),
        guestName: item.guestName || '-',
        mobile: cleanMobile,
        payerRef: rawTxn.replace(/^(PENDING:|FAILED:)/, '') || '-',
        checkIn: String(checkInVal || '').slice(0, 10) || '-',
        checkOut: String(checkOutVal || '').slice(0, 10) || '-',
        nights,
        status: statusLabel,
        isRejected: isRejectedOrCancelled,
        isPending,
        isConfirmed: !isRejectedOrCancelled && !isPending,
        listedAmount,
        slipAmount,
      };
    });

    const totalListed = rows.reduce((s, r) => s + r.listedAmount, 0);
    const totalPayable = rows.reduce((s, r) => s + r.slipAmount, 0);
    const confirmedTotal = rows
      .filter((r) => r.isConfirmed)
      .reduce((s, r) => s + r.slipAmount, 0);
    const pendingTotal = rows
      .filter((r) => r.isPending)
      .reduce((s, r) => s + r.slipAmount, 0);

    const istMeta = this.formatIstMeta();

    if (format === 'json') {
      return res.json({
        ok: true,
        mobile: cleanMobile,
        generatedAt: istMeta.dateTimeDisplay,
        count: rows.length,
        rows,
        summary: {
          totalListed,
          totalPayable,
          confirmedTotal,
          pendingTotal,
        },
      });
    }

    const firstRow: MobileSlipRow | undefined = rows[0];
    const bookingPayload = firstRow
      ? {
          id: firstRow.id,
          bookingGroupId: firstRow.bookingGroupId,
          guestName: firstRow.guestName,
          mobile: firstRow.mobile,
          checkIn: firstRow.checkIn,
          checkOut: firstRow.checkOut,
          purpose: 'Consolidated Mobile Slip',
          paymentMethod: 'Multi-Room Summary',
          transactionId: firstRow.payerRef,
        }
      : {
          id: 'ALL',
          bookingGroupId: '-',
          guestName: 'Guest',
          mobile: cleanMobile,
          checkIn: '-',
          checkOut: '-',
          purpose: 'Consolidated Mobile Slip',
          paymentMethod: 'Multi-Room Summary',
          transactionId: '-',
        };

    return res.render('receipt', {
      hotelName: 'Hotel Galaxy Palace & Rest House',
      hotelAddress: 'Main Road / Station Road, Sultanganj, Bhagalpur, Bihar',
      booking: bookingPayload,
      rooms: rows.map((r) => ({
        ...r,
        effectiveAmount: r.slipAmount,
      })),
      nights: firstRow?.nights ?? 1,
      totalAmount: totalPayable,
      backUrl: '/admin',
      timeZone: this.hotelTimeZone,
      istDate: istMeta.dateDisplay,
      istMonthYear: istMeta.monthYear,
      isConsolidatedSlip: true,
      summary: {
        totalListed,
        totalPayable,
        confirmedTotal,
        pendingTotal,
      },
    });
  }

  // 5D. Booking Records Page
  @Get('bookings')
  async viewBookingRecords(@Req() req: Request, @Res() res: Response) {
    if (req.cookies?.['admin_logged_in'] !== 'true') {
      return res.redirect('/admin/login');
    }

    const bookings = await this.appService.getAllBookings();
    return res.render('bookings', { bookings });
  }

  // 6. Walk-in / Reception Booking from Admin Dashboard (Auto Per-Room Listed Price * Nights)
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

      const allRooms: any[] = await this.appService.getAllRooms();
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
        listedSum > 0
          ? roomAmounts
          : roomIdList.map((_, idx) => {
              const share = Math.round(manualTotal / roomIdList.length);
              return idx === roomIdList.length - 1
                ? manualTotal - share * (roomIdList.length - 1)
                : share;
            });

      const totalAmount = finalRoomAmounts.reduce((a, b) => a + b, 0);

      for (let i = 0; i < roomIdList.length; i++) {
        const rId = roomIdList[i];
        const singleRoomTotal = finalRoomAmounts[i];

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

  // 7. Room Checkout from Admin Dashboard (Safe & Error-Free Reset)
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

  // 8. Delete Booking History from Admin Dashboard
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

  // 9. Show Forgot Password Page
  @Get('admin/forgot-password')
  @Render('forgot-password')
  forgotPasswordPage() {
    return { error: null, message: null, email: '' };
  }

  // 10. Send 6-Digit OTP to Registered Email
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

  // 11. Verify OTP and Reset Password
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

  // 12. Admin Logout
  @Get('admin/logout')
  adminLogout(@Res() res: Response) {
    res.clearCookie('admin_logged_in');
    return res.redirect('/admin/login');
  }

  // 13. AI Help Center Chat Endpoint (Gemini AI)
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

      const data = await response.json();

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
