import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Room } from './room.entity';
import { Booking } from './booking.entity';
import { Admin } from './admin.entity';

export type PriceMode = 'LOCKED' | 'MANUAL';

export interface BookRoomMetaInput {
  roomId: number;
  guestName: string;
  mobile: string;
  checkIn: string;
  checkOut: string;
  totalAmount: number;
  paymentMethod: string;
  transactionId: string;
  purpose?: string;
  bookingGroupId?: string;
  roomAmount?: number;
  perNightPrice?: number;
  priceMode?: PriceMode;
}

@Injectable()
export class AppService implements OnModuleInit {
  private currentOtp: { code: string; expiresAt: number } | null = null;
  private showRoomPrice = true;
  private priceMode: PriceMode = 'MANUAL';

  constructor(
    @InjectRepository(Room)
    private readonly roomRepo: Repository<Room>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
  ) {}

  private normalizeMobile(raw?: string | null): string {
    return String(raw || '').replace(/\D/g, '').slice(-10);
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

  private normalizePriceMode(raw?: string | null): PriceMode {
    return String(raw || '').toUpperCase() === 'LOCKED' ? 'LOCKED' : 'MANUAL';
  }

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
    this.showRoomPrice = Boolean(isVisible);
  }

  // Admin Price Mode (LOCKED / MANUAL) Getters & Setters
  async getPriceMode(): Promise<PriceMode> {
    return this.priceMode;
  }

  async setPriceMode(mode: PriceMode): Promise<void> {
    const normalized = this.normalizePriceMode(mode);
    this.priceMode = normalized;
    if (normalized === 'LOCKED') {
      this.showRoomPrice = true;
    }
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

  // Helper: Room ko free karein agar us par koi dusri active booking na ho
  private async releaseRoomIfUnused(
    roomNumber: string,
    excludeBookingId: number,
  ): Promise<void> {
    const cleanRoom = String(roomNumber || '').trim();
    if (!cleanRoom) return;

    const room = await this.roomRepo.findOne({
      where: { roomNumber: cleanRoom },
    });
    if (!room) return;

    const remaining = await this.bookingRepo.find({
      where: { roomNumber: cleanRoom },
    });
    const stillBooked = remaining.some(
      (b: any) =>
        b.id !== excludeBookingId &&
        b.status !== 'Rejected' &&
        b.status !== 'Cancelled' &&
        b.status !== 'Checked-Out',
    );
    if (!stillBooked) {
      room.isBooked = false;
      await this.roomRepo.save(room);
    }
  }

  // Helper: Per-room amount (priceMode & nights aware)
  private computeBookingRoomAmount(b: any, allRooms: Room[]): number {
    const roomObj = allRooms.find(
      (r) =>
        String(r.roomNumber || '').trim() ===
        String(b.roomNumber || '').trim(),
    );
    const checkIn = b.checkIn || b.checkInDate || '';
    const checkOut = b.checkOut || b.checkOutDate || '';
    const nights = this.calculateNights(checkIn, checkOut);
    const mode = this.normalizePriceMode(b.priceMode || this.priceMode);

    if (mode === 'LOCKED' && roomObj && Number(roomObj.price) > 0) {
      return Number(roomObj.price) * nights;
    }
    if (Number(b.roomAmount) > 0) {
      return Number(b.roomAmount);
    }
    if (Number(b.perNightPrice) > 0) {
      return Number(b.perNightPrice) * nights;
    }
    if (roomObj && Number(roomObj.price) > 0) {
      return Number(roomObj.price) * nights;
    }
    return Number(b.amount) || 0;
  }

  // Helper: Group ke active rooms ka total recalculate karke update karein
  private async recalculateGroupAmounts(
    bookingGroupId?: string | null,
    fallbackBooking?: any,
  ): Promise<number> {
    const allBookings: any[] = await this.bookingRepo.find();
    const allRooms = await this.roomRepo.find();

    const groupBookings = allBookings.filter((b: any) => {
      if (bookingGroupId) {
        return b.bookingGroupId === bookingGroupId;
      }
      if (!fallbackBooking) return false;
      const sameGuest =
        this.normalizeMobile(b.mobile || b.mobileNumber) ===
          this.normalizeMobile(
            fallbackBooking.mobile || fallbackBooking.mobileNumber,
          ) &&
        String(b.guestName || '').trim().toLowerCase() ===
          String(fallbackBooking.guestName || '').trim().toLowerCase();
      const sameDates =
        (b.checkIn || b.checkInDate || '') ===
          (fallbackBooking.checkIn || fallbackBooking.checkInDate || '') &&
        (b.checkOut || b.checkOutDate || '') ===
          (fallbackBooking.checkOut || fallbackBooking.checkOutDate || '');
      return sameGuest && sameDates;
    });

    const activeBookings = groupBookings.filter(
      (b: any) =>
        b.status !== 'Rejected' &&
        b.status !== 'Cancelled' &&
        b.status !== 'Checked-Out',
    );

    const updatedTotal = activeBookings.reduce(
      (sum, b: any) => sum + this.computeBookingRoomAmount(b, allRooms),
      0,
    );

    for (const b of groupBookings) {
      const computedRoomAmt = this.computeBookingRoomAmount(b, allRooms);
      if ('roomAmount' in b || !b.roomAmount) {
        b.roomAmount = computedRoomAmt;
      }
      if (b.status === 'Rejected' || b.status === 'Cancelled') {
        b.amount = 0;
      } else {
        b.amount = updatedTotal;
      }
      await this.bookingRepo.save(b);
    }

    return updatedTotal;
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
      const activeBookingsForRoom = allBookings.filter((b: any) => {
        const isSameRoom =
          Number(b.roomId) === Number(room.id) ||
          String(b.roomNumber || '').trim() === String(room.roomNumber).trim();

        return (
          isSameRoom &&
          b.status !== 'Checked-Out' &&
          b.status !== 'Rejected' &&
          b.status !== 'Cancelled'
        );
      });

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

  // 2. Sabhi active bookings database se nikalein (index.hbs aur bookings.hbs ke liye)
  async getAllBookings(): Promise<any[]> {
    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'DESC' },
    });

    return allBookings
      .filter(
        (b: any) =>
          b.status !== 'Checked-Out' &&
          b.status !== 'Rejected' &&
          b.status !== 'Cancelled',
      )
      .map((b: any) => ({
        ...b,
        mobileNumber: b.mobileNumber || b.mobile || '',
        checkInDate: b.checkInDate || b.checkIn || '',
        checkOutDate: b.checkOutDate || b.checkOut || '',
        purpose: b.purpose || 'Normal Stay',
        priceMode: this.normalizePriceMode(b.priceMode || this.priceMode),
      }));
  }

  // 3A. Metadata-aware booking method (called by AppController when available)
  async bookRoomWithMeta(input: BookRoomMetaInput): Promise<any> {
    const room = await this.roomRepo.findOne({ where: { id: input.roomId } });
    if (!room) {
      throw new Error('Room nahi mila!');
    }

    if (!input.guestName || !input.checkIn || !input.checkOut) {
      throw new Error('Guest ka naam aur Check-in/Check-out date zaroori hai!');
    }

    const cleanMobile =
      this.normalizeMobile(input.mobile) || input.mobile.trim();
    const allBookings: any[] = await this.bookingRepo.find();
    const isAlreadyBooked = allBookings.some((b: any) => {
      const isSameRoom =
        Number(b.roomId) === Number(room.id) ||
        String(b.roomNumber || '').trim() === String(room.roomNumber).trim();

      if (
        !isSameRoom ||
        b.status === 'Checked-Out' ||
        b.status === 'Rejected' ||
        b.status === 'Cancelled'
      ) {
        return false;
      }

      const bCheckIn = b.checkInDate || b.checkIn || '';
      const bCheckOut = b.checkOutDate || b.checkOut || '';

      return input.checkIn < bCheckOut && input.checkOut > bCheckIn;
    });

    if (isAlreadyBooked) {
      throw new Error(
        `Room ${room.roomNumber} in dates par pehle se booked hai!`,
      );
    }

    const nights = this.calculateNights(input.checkIn, input.checkOut);
    const mode = this.normalizePriceMode(input.priceMode || this.priceMode);
    const cleanPurpose =
      input.purpose && input.purpose.trim()
        ? input.purpose.trim()
        : 'Normal Stay';

    const resolvedRoomAmount =
      mode === 'LOCKED'
        ? Number(room.price || 0) * nights
        : Number(input.roomAmount) > 0
          ? Number(input.roomAmount)
          : Number(input.perNightPrice) > 0
            ? Number(input.perNightPrice) * nights
            : Number(room.price) || Number(input.totalAmount) || 0;

    const resolvedPerNight =
      input.perNightPrice && Number(input.perNightPrice) > 0
        ? Number(input.perNightPrice)
        : nights > 0
          ? Math.round(resolvedRoomAmount / nights)
          : resolvedRoomAmount;

    const groupId =
      input.bookingGroupId || `GRP-${Date.now()}-${cleanMobile.slice(-4)}`;

    const bookingPayload: any = {
      bookingGroupId: groupId,
      roomId: room.id,
      roomNumber: room.roomNumber,
      roomType: (room as any).type || (room as any).roomType || 'AC',
      guestName: input.guestName.trim(),
      mobile: cleanMobile,
      mobileNumber: cleanMobile,
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      checkInDate: input.checkIn,
      checkOutDate: input.checkOut,
      purpose: cleanPurpose,
      priceMode: mode,
      perNightPrice: resolvedPerNight,
      roomAmount: resolvedRoomAmount,
      amount: Number(input.totalAmount) || resolvedRoomAmount,
      paymentMethod: input.paymentMethod || 'Online UPI',
      transactionId: input.transactionId || '',
      status: 'Pending Verify',
    };

    const newBooking = this.bookingRepo.create(bookingPayload);
    const savedBooking = await this.bookingRepo.save(newBooking);

    await this.recalculateGroupAmounts(groupId, savedBooking);

    room.isBooked = true;
    await this.roomRepo.save(room);

    return this.bookingRepo.findOne({ where: { id: (savedBooking as any).id } });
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
    bookingGroupId?: string,
    roomAmount?: number,
  ): Promise<any> {
    return this.bookRoomWithMeta({
      roomId,
      guestName,
      mobile: mobileNumber,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      totalAmount: amount,
      paymentMethod,
      transactionId,
      purpose,
      bookingGroupId,
      roomAmount,
      priceMode: this.priceMode,
    });
  }

  // 3B. Admin Payment Verification (PAID / FAILED ko database mein save + group recalculate)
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
      booking.status = 'Confirmed';
      booking.transactionId = cleanTxn || 'VERIFIED-CASH';
      if (!booking.roomAmount || Number(booking.roomAmount) <= 0) {
        const allRooms = await this.roomRepo.find();
        booking.roomAmount = this.computeBookingRoomAmount(booking, allRooms);
      }
      await this.bookingRepo.save(booking);
      await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
    } else {
      booking.status = 'Rejected';
      booking.amount = 0;
      booking.transactionId = cleanTxn ? `FAILED:${cleanTxn}` : 'FAILED';
      await this.bookingRepo.save(booking);

      await this.releaseRoomIfUnused(booking.roomNumber, booking.id);
      await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
    }
  }

  // 3C. Receipt / Slip Data (Sabhi rooms: active + rejected/cancelled with ₹0, aur updated total)
  async getReceiptData(bookingId: number) {
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (!booking) {
      throw new Error('Booking nahi mili!');
    }

    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'ASC' },
    });
    const allRooms = await this.roomRepo.find();

    const groupBookings = allBookings.filter((b: any) => {
      if (booking.bookingGroupId) {
        return b.bookingGroupId === booking.bookingGroupId;
      }
      return (
        this.normalizeMobile(b.mobile || b.mobileNumber) ===
          this.normalizeMobile(booking.mobile || booking.mobileNumber) &&
        (b.checkIn || '') === (booking.checkIn || '')
      );
    });

    const slipRooms = groupBookings
      .filter((b: any) => b.status !== 'Checked-Out')
      .map((b: any) => {
        const nights = this.calculateNights(
          b.checkIn || b.checkInDate,
          b.checkOut || b.checkOutDate,
        );
        const listedAmount = this.computeBookingRoomAmount(b, allRooms);
        const isRejected = b.status === 'Rejected' || b.status === 'Cancelled';
        const effectiveAmount = isRejected ? 0 : listedAmount;
        const perNightPrice =
          nights > 0 ? Math.round(effectiveAmount / nights) : effectiveAmount;

        return {
          ...b,
          nights,
          priceMode: this.normalizePriceMode(b.priceMode || this.priceMode),
          perNightPrice,
          listedAmount,
          effectiveAmount,
          isRejected,
        };
      });

    const totalAmount = slipRooms.reduce(
      (sum: number, r: any) => sum + Number(r.effectiveAmount || 0),
      0,
    );

    return {
      booking: {
        ...booking,
        priceMode: this.normalizePriceMode(booking.priceMode || this.priceMode),
      },
      rooms: slipRooms,
      totalAmount,
    };
  }

  // 3D. Public: Mobile number se booking groups aur slips fetch karein
  async getBookingsByMobile(mobile: string) {
    const cleanMob = this.normalizeMobile(mobile);
    if (!/^[0-9]{10}$/.test(cleanMob)) return [];

    const allBookings: any[] = await this.bookingRepo.find({
      order: { id: 'DESC' },
    });
    const allRooms = await this.roomRepo.find();

    const matching = allBookings.filter((b: any) => {
      const bMob = this.normalizeMobile(b.mobile || b.mobileNumber);
      return bMob === cleanMob && b.status !== 'Checked-Out';
    });

    const groups = new Map<string, any[]>();
    for (const b of matching) {
      const key = b.bookingGroupId || `SINGLE-${b.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(b);
    }

    const result: any[] = [];
    for (const [groupKey, rows] of groups.entries()) {
      const sortedRows = [...rows].sort((a, b) => Number(a.id) - Number(b.id));
      const anchor = sortedRows[0];
      const rooms = sortedRows.map((b: any) => {
        const nights = this.calculateNights(
          b.checkIn || b.checkInDate,
          b.checkOut || b.checkOutDate,
        );
        const listedAmount = this.computeBookingRoomAmount(b, allRooms);
        const isRejected = b.status === 'Rejected' || b.status === 'Cancelled';
        const effectiveAmount = isRejected ? 0 : listedAmount;
        return {
          ...b,
          nights,
          priceMode: this.normalizePriceMode(b.priceMode || this.priceMode),
          perNightPrice:
            nights > 0 ? Math.round(effectiveAmount / nights) : effectiveAmount,
          listedAmount,
          effectiveAmount,
          isRejected,
        };
      });
      const totalAmount = rooms.reduce(
        (sum, r) => sum + Number(r.effectiveAmount || 0),
        0,
      );
      result.push({ groupKey, booking: anchor, rooms, totalAmount });
    }
    return result;
  }

  // 3E. Public / Admin: Booking Edit / Correction
  async updateBookingById(
    bookingId: number,
    body: {
      mobile?: string;
      guestName?: string;
      roomType?: string;
      checkIn?: string;
      checkOut?: string;
      amount?: number;
      status?: 'Confirmed' | 'Pending Verify' | 'Rejected' | 'Cancelled';
    },
  ) {
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (!booking) {
      throw new Error('Booking nahi mili!');
    }

    if (body.mobile) {
      const reqMob = this.normalizeMobile(body.mobile);
      const bookMob = this.normalizeMobile(
        booking.mobile || booking.mobileNumber,
      );
      if (reqMob && bookMob !== reqMob) {
        throw new Error('Mobile number match nahi hua!');
      }
    }

    if (body.guestName !== undefined && String(body.guestName).trim()) {
      booking.guestName = String(body.guestName).trim();
    }
    if (body.roomType !== undefined && String(body.roomType).trim()) {
      booking.roomType = String(body.roomType).trim();
    }
    if (body.checkIn) {
      booking.checkIn = body.checkIn;
      if ('checkInDate' in booking) booking.checkInDate = body.checkIn;
    }
    if (body.checkOut) {
      if ('checkOut' in booking) booking.checkOut = body.checkOut;
      if ('checkOutDate' in booking) booking.checkOutDate = body.checkOut;
    }
    if (body.amount !== undefined && !Number.isNaN(Number(body.amount))) {
      booking.roomAmount = Number(body.amount);
      booking.amount = Number(body.amount);
    }
    if (body.status) {
      booking.status = body.status;
    }

    await this.bookingRepo.save(booking);

    if (booking.status === 'Rejected' || booking.status === 'Cancelled') {
      await this.releaseRoomIfUnused(booking.roomNumber, booking.id);
    }

    await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
    return this.getReceiptData(booking.id);
  }

  // 3F. Public: Customer khud apna room cancel karein + group recalculate
  async customerCancelRoom(bookingId: number, mobile: string) {
    const cleanMob = this.normalizeMobile(mobile);
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (!booking) throw new Error('Booking nahi mili!');

    const bMob = this.normalizeMobile(booking.mobile || booking.mobileNumber);
    if (bMob !== cleanMob) throw new Error('Mobile number match nahi hua!');

    booking.status = 'Cancelled';
    booking.amount = 0;
    await this.bookingRepo.save(booking);

    await this.releaseRoomIfUnused(booking.roomNumber, booking.id);
    await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
    return this.getReceiptData(booking.id);
  }

  // 3G. Public: Customer apna room swap/change karein + group recalculate
  async customerSwapRoom(bookingId: number, mobile: string, newRoomId: number) {
    const cleanMob = this.normalizeMobile(mobile);
    const booking: any = await this.bookingRepo.findOne({
      where: { id: bookingId },
    });
    if (!booking) throw new Error('Booking nahi mili!');

    const bMob = this.normalizeMobile(booking.mobile || booking.mobileNumber);
    if (bMob !== cleanMob) throw new Error('Mobile number match nahi hua!');

    const newRoom = await this.roomRepo.findOne({
      where: { id: Number(newRoomId) },
    });
    if (!newRoom) throw new Error('Naya room nahi mila!');

    const checkIn = booking.checkIn || booking.checkInDate;
    const checkOut = booking.checkOut || booking.checkOutDate;
    const allBookings: any[] = await this.bookingRepo.find();

    const conflict = allBookings.some((b: any) => {
      if (b.id === booking.id) return false;
      const sameRoom =
        Number(b.roomId) === Number(newRoom.id) ||
        String(b.roomNumber || '').trim() === String(newRoom.roomNumber).trim();
      if (
        !sameRoom ||
        b.status === 'Rejected' ||
        b.status === 'Cancelled' ||
        b.status === 'Checked-Out'
      ) {
        return false;
      }
      const bIn = b.checkIn || b.checkInDate || '';
      const bOut = b.checkOut || b.checkOutDate || '';
      return checkIn < bOut && checkOut > bIn;
    });
    if (conflict) {
      throw new Error(`Room ${newRoom.roomNumber} in dates par booked hai!`);
    }

    const nights = this.calculateNights(checkIn, checkOut);
    const oldRoomNumber = String(booking.roomNumber || '');

    booking.roomId = newRoom.id;
    booking.roomNumber = newRoom.roomNumber;
    booking.roomType =
      (newRoom as any).type || (newRoom as any).roomType || 'AC';
    booking.perNightPrice = Number(newRoom.price || 0);
    booking.roomAmount = Number(newRoom.price || 0) * nights;
    booking.status = 'Pending Verify';
    await this.bookingRepo.save(booking);

    if (oldRoomNumber !== String(newRoom.roomNumber)) {
      await this.releaseRoomIfUnused(oldRoomNumber, booking.id);
    }

    newRoom.isBooked = true;
    await this.roomRepo.save(newRoom);

    await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
    return this.getReceiptData(booking.id);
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
    const allRooms = await this.roomRepo.find();

    const normalizedBookings = allBookings.map((b: any) => {
      const roomAmount = this.computeBookingRoomAmount(b, allRooms);
      const isRejected = b.status === 'Rejected' || b.status === 'Cancelled';

      return {
        ...b,
        mobile: b.mobile || b.mobileNumber || '',
        mobileNumber: b.mobileNumber || b.mobile || '',
        checkIn: b.checkIn || b.checkInDate || '',
        checkOut: b.checkOut || b.checkOutDate || '',
        checkInDate: b.checkInDate || b.checkIn || '',
        checkOutDate: b.checkOutDate || b.checkOut || '',
        purpose: b.purpose || 'Normal Stay',
        priceMode: this.normalizePriceMode(b.priceMode || this.priceMode),
        roomAmount,
        effectiveAmount: isRejected ? 0 : roomAmount,
      };
    });

    const filteredHistory =
      selectedYear === 'all'
        ? normalizedBookings
        : normalizedBookings.filter((b: any) =>
            String(b.checkIn || '').startsWith(selectedYear),
          );

    const totalEarning = filteredHistory
      .filter(
        (item: any) =>
          item.status !== 'Rejected' && item.status !== 'Cancelled',
      )
      .reduce((sum, item: any) => sum + Number(item.effectiveAmount || 0), 0);

    return {
      history: filteredHistory,
      totalEarning,
      yearsList,
      selectedYear,
    };
  }

  // 6. Room Checkout (Khali) karein — Safe Reset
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
    if (!booking) return;

    await this.bookingRepo.delete(bookingId);
    await this.releaseRoomIfUnused(booking.roomNumber, bookingId);
    await this.recalculateGroupAmounts(booking.bookingGroupId, booking);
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