import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Res,
  Req,
  Render,
  Query,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import { AppService } from './app.service';

@Controller()
export class AppController {
  private showRoomPriceFlag = true;

  constructor(private readonly appService: AppService) {}

  private async getShowPriceState(): Promise<boolean> {
    const serviceAny = this.appService as any;
    if (typeof serviceAny.getShowRoomPrice === 'function') {
      return Boolean(await serviceAny.getShowRoomPrice());
    }
    return this.showRoomPriceFlag;
  }

  // 1. Main Website Homepage (For Customers)
  @Get()
  @Render('index')
  async root(@Query('date') date?: string) {
    const selectedDate =
      date ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Kolkata',
      });

    const rooms = await this.appService.getAllRooms(selectedDate);
    const bookings = await this.appService.getAllBookings();
    const availableRooms = rooms.filter((r: any) => !r.isBooked);
    const availableCount = availableRooms.length;
    const bookedCount = rooms.length - availableCount;
    const showPrice = await this.getShowPriceState();

    return {
      rooms,
      bookings,
      availableRooms,
      availableCount,
      bookedCount,
      selectedDate,
      showPrice,
    };
  }

  // 2. Customer Online Room Booking (Multiple Rooms + Manual Price when Price is Hidden)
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

      const guestMobile = String(body.mobileNumber || body.mobile || '').trim();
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
      const nights = Math.max(
        1,
        Math.ceil(
          (new Date(checkOut).getTime() - new Date(checkIn).getTime()) /
            (1000 * 60 * 60 * 24),
        ),
      );

      const allRooms: any[] = await this.appService.getAllRooms();
      const selectedRooms = allRooms.filter((r: any) =>
        roomIdList.includes(Number(r.id)),
      );

      let totalAmountAllRooms = 0;

      if (!showPrice) {
        const manualPerNight = Number(body.manualPrice || 0);
        if (!manualPerNight || manualPerNight <= 0) {
          return res.send(
            `<script>alert('Please enter a valid manual price per night!'); window.history.back();</script>`,
          );
        }
        totalAmountAllRooms = manualPerNight * nights;
      } else {
        totalAmountAllRooms = Number(body.amount) || 0;
        if (totalAmountAllRooms <= 0) {
          const perNightSum = selectedRooms.reduce(
            (sum: number, r: any) => sum + Number(r.price || 0),
            0,
          );
          totalAmountAllRooms = perNightSum * nights;
        }
      }

      const perRoomShare =
        roomIdList.length > 0
          ? Math.round(totalAmountAllRooms / roomIdList.length)
          : totalAmountAllRooms;

      for (let i = 0; i < roomIdList.length; i++) {
        const rId = roomIdList[i];
        const roomAmount =
          i === roomIdList.length - 1
            ? totalAmountAllRooms - perRoomShare * (roomIdList.length - 1)
            : perRoomShare;

        await this.appService.bookRoom(
          rId,
          guestName,
          guestMobile,
          checkIn,
          checkOut,
          roomAmount,
          body.paymentMethod || 'Online UPI (QR Scan)',
          `PENDING:${payerMobile}`,
          purpose,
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

  // 5. Show Admin Dashboard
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

    const stats = await this.appService.getDashboardStats(year);

    const mappedHistory = (stats.history || []).map((item: any) => {
      const rawTxn = String(item.transactionId || '').trim();
      const isPending = rawTxn.startsWith('PENDING:');
      const isFailed =
        !rawTxn || rawTxn === 'FAILED' || rawTxn.startsWith('FAILED:');
      const cleanTxn = rawTxn.replace(/^(PENDING:|FAILED:)/, '');
      return {
        ...item,
        cleanTransactionId: cleanTxn === 'FAILED' ? '' : cleanTxn,
        isPending,
        isFailed,
        isPaid: !isPending && !isFailed,
      };
    });

    return res.render('admin-dashboard', {
      rooms,
      availableRooms,
      totalRooms,
      availableCount,
      bookedCount,
      history: mappedHistory,
      totalEarning: stats.totalEarning,
      yearsList: stats.yearsList,
      selectedYear: stats.selectedYear,
      showPrice,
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
        await serviceAny.bookingRepo.save(booking);
      }
    }

    return res.redirect('/admin');
  }

  // 5C. Admin Verify Payment: Mark as FAILED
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
        await serviceAny.bookingRepo.save(booking);
      }
    }

    return res.redirect('/admin');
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

  // 6. Walk-in / Reception Booking from Admin Dashboard (Single or Multiple Rooms)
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

      const txnRef = String(body.transactionId || '').trim();
      const purpose = String(body.purpose || 'Normal Stay').trim();
      const totalAmount = Number(body.amount) || 0;
      const perRoomShare =
        roomIdList.length > 0
          ? Math.round(totalAmount / roomIdList.length)
          : totalAmount;

      for (let i = 0; i < roomIdList.length; i++) {
        const rId = roomIdList[i];
        const roomAmount =
          i === roomIdList.length - 1
            ? totalAmount - perRoomShare * (roomIdList.length - 1)
            : perRoomShare;

        await this.appService.bookRoom(
          rId,
          String(body.guestName || '').trim(),
          String(body.mobileNumber || body.mobile || '').trim(),
          body.checkInDate || body.checkIn,
          body.checkOutDate || body.checkOut,
          roomAmount,
          body.paymentMethod || 'Reception Desk',
          txnRef,
          purpose,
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
    } catch (e) {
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
