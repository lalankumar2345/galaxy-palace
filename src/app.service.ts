import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Room } from './room.entity';
import { Booking } from './booking.entity';
import { Admin } from './admin.entity';

@Injectable()
export class AppService implements OnModuleInit {
  private currentOtp: { code: string; expiresAt: number } | null = null;
  private showRoomPrice = true;

  constructor(
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
  ) {}

  // Server start hone par 18 rooms aur default admin seed karega
  async onModuleInit() {
    const roomCount = await this.roomRepo.count();
    if (roomCount === 0) {
      const initialRooms: Partial<Room>[] = [
        { roomNumber: '102', type: 'AC', price: 1800, isBooked: false },
        { roomNumber: '103', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '104', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '105', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '106', type: 'AC', price: 1600, isBooked: false },
        { roomNumber: '107', type: 'AC', price: 1800, isBooked: false },
        { roomNumber: '108', type: 'AC', price: 1600, isBooked: false },
        { roomNumber: '109', type: 'Non-AC', price: 800, isBooked: false },
        { roomNumber: '110', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '201', type: 'AC', price: 1800, isBooked: false },
        { roomNumber: '202', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '203', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '204', type: 'AC', price: 1600, isBooked: false },
        { roomNumber: '205', type: 'AC', price: 1600, isBooked: false },
        { roomNumber: '206', type: 'AC', price: 1800, isBooked: false },
        { roomNumber: '207', type: 'AC', price: 1600, isBooked: false },
        { roomNumber: '208', type: 'Non-AC', price: 1000, isBooked: false },
        { roomNumber: '209', type: 'Non-AC', price: 1000, isBooked: false },
      ];
      await this.roomRepo.save(initialRooms);
      console.log('✅ 18 Rooms database mein initialize ho gaye!');
    }

    const adminCount = await this.adminRepo.count();
    if (adminCount === 0) {
      await this.adminRepo.save({
        username: process.env.ADMIN_USER || 'admin',
        password: process.env.ADMIN_PASS || 'admin123',
        email: process.env.ADMIN_EMAIL || 'lalankumar2345@gmail.com',
      });
      console.log('✅ Default Admin database mein save ho gaya!');
    }
  }

  // Price Show / Hide Flag Getters & Setters
  async getShowRoomPrice(): Promise<boolean> {
    return this.showRoomPrice;
  }

  async setShowRoomPrice(isVisible: boolean): Promise<void> {
    this.showRoomPrice = isVisible;
  }

  // Admin Dashboard se Room Number, Type aur Price Update karein
  async updateRoomDetails(
    roomId: number,
    roomNumber: string,
    type: string,
    price: number,
  ): Promise<void> {
    const room = await this.roomRepo.findOne({ where: { id: roomId } });
    if (!room) return;

    if (roomNumber) room.roomNumber = roomNumber;
    if (type) {
      if ('type' in room) (room as any).type = type;
      if ('roomType' in room) (room as any).roomType = type;
    }
    if (price > 0) room.price = price;

    await this.roomRepo.save(room);
  }

  // 1. Sabhi rooms aur kisi specific date ki availability database se nikalein
  async getAllRooms(selectedDate?: string): Promise<any[]> {
    const rooms = await this.roomRepo.find({ order: { id: 'ASC' } });
    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'DESC' },
    });

    const targetDate =
      selectedDate ||
      new Date().toLocaleDateString('en-CA', {
        timeZone: 'Asia/Kolkata',
      });

    return rooms.map((room) => {
      // Pehle us room ki active (non-checked-out) booking dhundhein
      const activeBookingsForRoom = allBookings.filter((b: any) => {
        const isSameRoom =
          Number(b.roomId) === Number(room.id) ||
          String(b.roomNumber || '').trim() === String(room.roomNumber).trim();

        return isSameRoom && b.status !== 'Checked-Out';
      });

      // Date ke hisab se matching booking
      const dateMatchedBooking = activeBookingsForRoom.find((b: any) => {
        const bCheckIn = b.checkInDate || b.checkIn || '';
        const bCheckOut = b.checkOutDate || b.checkOut || '';
        return (
          bCheckIn &&
          bCheckOut &&
          targetDate >= bCheckIn &&
          targetDate < bCheckOut
        );
      });

      // Agar selectedDate pass nahi hui (Admin Dashboard) aur room manually booked hai
      const currentBooking =
        dateMatchedBooking ||
        (!selectedDate && room.isBooked ? activeBookingsForRoom[0] : null);

      if (currentBooking) {
        return {
          ...room,
          isBooked: true,
          guestName: currentBooking.guestName,
          mobileNumber:
            currentBooking.mobileNumber || currentBooking.mobile || '',
          checkInDate:
            currentBooking.checkInDate || currentBooking.checkIn || '',
          checkOutDate:
            currentBooking.checkOutDate || currentBooking.checkOut || '',
          purpose: currentBooking.purpose || 'Normal Stay',
          transactionId: currentBooking.transactionId || '',
        };
      }

      return {
        ...room,
        isBooked: false,
        guestName: null,
        mobileNumber: null,
        checkInDate: null,
        checkOutDate: null,
        transactionId: null,
      };
    });
  }

  // 2. Sabhi bookings database se nikalein (index.hbs aur bookings.hbs ke liye)
  async getAllBookings(): Promise<any[]> {
    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'DESC' },
    });

    return allBookings
      .filter((b: any) => b.status !== 'Checked-Out')
      .map((b: any) => ({
        ...b,
        mobileNumber: b.mobileNumber || b.mobile || '',
        checkInDate: b.checkInDate || b.checkIn || '',
        checkOutDate: b.checkOutDate || b.checkOut || '',
        purpose: b.purpose || 'Normal Stay',
      }));
  }

  // 3. Naya room book karein aur permanently MySQL/TiDB mein save karein
  async bookRoom(
    roomId: number,
    guestName: string,
    mobileNumber: string,
    checkInDate: string,
    checkOutDate: string,
    amount: number,
    paymentMethod: string,
    transactionId: string,
    purpose?: string,
  ): Promise<any> {
    const room = await this.roomRepo.findOne({ where: { id: roomId } });
    if (!room) {
      throw new Error('Room nahi mila!');
    }

    if (!guestName || !checkInDate || !checkOutDate) {
      throw new Error('Guest ka naam aur Check-in/Check-out date zaroori hai!');
    }

    const allBookings: any[] = await this.bookingRepo.find();
    const isAlreadyBooked = allBookings.some((b: any) => {
      const isSameRoom =
        Number(b.roomId) === Number(room.id) ||
        String(b.roomNumber || '').trim() === String(room.roomNumber).trim();

      if (!isSameRoom || b.status === 'Checked-Out') return false;

      const bCheckIn = b.checkInDate || b.checkIn || '';
      const bCheckOut = b.checkOutDate || b.checkOut || '';

      return checkInDate < bCheckOut && checkOutDate > bCheckIn;
    });

    if (isAlreadyBooked) {
      throw new Error(
        `Room ${room.roomNumber} in dates par pehle se booked hai!`,
      );
    }

    const cleanPurpose =
      purpose && purpose.trim() ? purpose.trim() : 'Normal Stay';

    const bookingPayload: any = {
      roomId: room.id,
      roomNumber: room.roomNumber,
      roomType: (room as any).type || (room as any).roomType || 'AC',
      guestName: guestName.trim(),
      mobile: mobileNumber.trim(),
      mobileNumber: mobileNumber.trim(),
      checkIn: checkInDate,
      checkOut: checkOutDate,
      checkInDate: checkInDate,
      checkOutDate: checkOutDate,
      purpose: cleanPurpose,
      amount: Number(amount) || Number(room.price) || 0,
      paymentMethod: paymentMethod || 'Online UPI',
      transactionId: transactionId || '',
      status: 'Active',
    };

    const newBooking = this.bookingRepo.create(bookingPayload);
    const savedBooking = await this.bookingRepo.save(newBooking);

    room.isBooked = true;
    await this.roomRepo.save(room);

    return savedBooking;
  }

  // 3B. Admin Payment Verification (PAID / FAILED ko database mein save karein)
  async updatePaymentStatus(
    bookingId: number,
    status: 'PAID' | 'FAILED',
  ): Promise<void> {
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (!booking) return;

    const cleanTxn = String(booking.transactionId || '')
      .replace(/^(PENDING:|FAILED:)/, '')
      .trim();

    if (status === 'PAID') {
      booking.transactionId = cleanTxn || 'VERIFIED-CASH';
    } else {
      booking.transactionId = cleanTxn ? `FAILED:${cleanTxn}` : 'FAILED';
    }

    await this.bookingRepo.save(booking);
  }

  // 4. Admin Login validate karein (Database + .env fallback)
  async validateAdmin(username: string, password: string): Promise<boolean> {
    const dbAdmin = await this.adminRepo.findOne({ where: { username } });
    if (dbAdmin && dbAdmin.password === password) {
      return true;
    }

    const envUser = process.env.ADMIN_USER || 'admin';
    const envPass = process.env.ADMIN_PASS || 'admin123';
    return username === envUser && password === envPass;
  }

  // 5. Admin Dashboard ke liye 20 saal ki history aur total earning nikalein
  async getDashboardStats(year?: string) {
    const currentYear = new Date().getFullYear();
    const yearsList = Array.from({ length: 20 }, (_, i) =>
      String(currentYear - i),
    );
    const selectedYear = year || 'all';

    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'DESC' },
    });

    const normalizedBookings = allBookings.map((b: any) => ({
      ...b,
      mobile: b.mobile || b.mobileNumber || '',
      mobileNumber: b.mobileNumber || b.mobile || '',
      checkIn: b.checkIn || b.checkInDate || '',
      checkOut: b.checkOut || b.checkOutDate || '',
      checkInDate: b.checkInDate || b.checkIn || '',
      checkOutDate: b.checkOutDate || b.checkOut || '',
      purpose: b.purpose || 'Normal Stay',
    }));

    const filteredHistory =
      selectedYear === 'all'
        ? normalizedBookings
        : normalizedBookings.filter((b: any) =>
            String(b.checkIn || '').startsWith(selectedYear),
          );

    const totalEarning = filteredHistory.reduce(
      (sum, item: any) => sum + (Number(item.amount) || 0),
      0,
    );

    return {
      history: filteredHistory,
      totalEarning,
      yearsList,
      selectedYear,
    };
  }

  // 6. Room Checkout (Khali) karein — Safe & Guaranteed Reset
  async checkoutRoom(roomId: number): Promise<void> {
    const room = await this.roomRepo.findOne({ where: { id: roomId } });
    if (room) {
      room.isBooked = false;
      await this.roomRepo.save(room);
    }

    const allBookings: any[] = await this.bookingRepo.find();
    for (const b of allBookings) {
      const isSameRoom =
        Number(b.roomId) === Number(roomId) ||
        (room &&
          String(b.roomNumber || '').trim() === String(room.roomNumber).trim());

      if (isSameRoom && b.status !== 'Checked-Out') {
        try {
          await this.bookingRepo.update(b.id, { status: 'Checked-Out' } as any);
        } catch (err) {
          console.error('Booking checkout update warning:', err);
        }
      }
    }
  }

  // 7. Booking History se record delete karein
  async deleteBooking(bookingId: number): Promise<void> {
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (booking) {
      if (booking.status !== 'Checked-Out') {
        const room = await this.roomRepo.findOne({
          where: booking.roomId
            ? { id: Number(booking.roomId) }
            : { roomNumber: String(booking.roomNumber || '') },
        });
        if (room) {
          await this.checkoutRoom(room.id);
        }
      }
      await this.bookingRepo.delete(bookingId);
    }
  }

  // 8. Registered Email par 6-digit OTP bhejein (Brevo API ke saath)
  async sendPasswordOtp(email: string): Promise<boolean> {
    const dbAdmin = await this.adminRepo.findOne({ where: {} });
    const registeredEmail = (
      dbAdmin?.email ||
      process.env.ADMIN_EMAIL ||
      'lalankumar2345@gmail.com'
    ).trim();

    if (!email || email.trim().toLowerCase() !== registeredEmail.toLowerCase()) {
      return false;
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    this.currentOtp = {
      code: otp,
      expiresAt: Date.now() + 10 * 60 * 1000,
    };

    console.log(`[Admin Password Reset] OTP for ${email}: ${otp}`);

    const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();

    if (!brevoApiKey) {
      console.error('❌ Render Environment mein BREVO_API_KEY set nahi hai!');
      return true;
    }

    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'api-key': brevoApiKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sender: {
            name: 'Hotel Galaxy Palace',
            email: registeredEmail,
          },
          to: [
            {
              email: registeredEmail,
              name: 'Admin - Hotel Galaxy Palace',
            },
          ],
          subject: 'Admin Password Reset OTP - Hotel Galaxy Palace',
          htmlContent: `
            <div style="font-family: Arial, sans-serif; padding: 20px; border: 1px solid #ddd; border-radius: 8px;">
              <h2 style="color: #1e3a8a;">Hotel Galaxy Palace & Rest House</h2>
              <p>Aapka Admin Password Reset karne ke liye 6-digit OTP neeche diya gaya hai:</p>
              <h1 style="background: #f3f4f6; padding: 12px 20px; display: inline-block; letter-spacing: 5px; color: #16a34a;">${otp}</h1>
              <p style="color: #666; font-size: 13px;">Yah OTP 10 minute ke liye valid hai.</p>
            </div>
          `,
        }),
      });

      if (response.ok) {
        console.log('✅ Brevo API ke zariye OTP safaltapoorvak bhej diya gaya!');
      } else {
        const errorText = await response.text();
        console.error('❌ Brevo API Error:', response.status, errorText);
      }
    } catch (err: any) {
      console.error('❌ Network Error while sending OTP:', err.message);
    }

    return true;
  }

  // 9. OTP verify karke naya password database mein update karein
  async verifyOtpAndResetPassword(
    email: string,
    otp: string,
    newPassword: string,
  ): Promise<boolean> {
    const dbAdmin = await this.adminRepo.findOne({ where: {} });
    const registeredEmail = (
      dbAdmin?.email ||
      process.env.ADMIN_EMAIL ||
      'lalankumar2345@gmail.com'
    ).trim();

    if (
      !this.currentOtp ||
      email?.trim().toLowerCase() !== registeredEmail.toLowerCase()
    ) {
      return false;
    }

    if (Date.now() > this.currentOtp.expiresAt) {
      this.currentOtp = null;
      return false;
    }

    if (this.currentOtp.code === otp?.trim() && newPassword?.trim()) {
      if (dbAdmin) {
        dbAdmin.password = newPassword.trim();
        await this.adminRepo.save(dbAdmin);
      }
      this.currentOtp = null;
      return true;
    }

    return false;
  }
}
