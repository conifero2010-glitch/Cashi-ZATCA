export type UserRole = 'admin' | 'manager' | 'cashier' | 'waiter';

export interface User {
  id: string;
  fullName: string;
  username: string;
  role: UserRole;
  pinCode: string; // 4-6 digit quick PIN
  isActive: boolean;
  createdAt: string;
}

export interface Category {
  id: string;
  nameAr: string;
  nameEn: string;
  sortOrder: number;
  isActive: boolean;
}

export interface Product {
  id: string;
  categoryId: string;
  nameAr: string;
  nameEn: string;
  description?: string;
  variants?: import("../utils/catalogPricing").CatalogOption[];
  modifierGroups?: import("../utils/catalogPricing").ModifierGroup[];
  prices?: Record<string, number>;
  availability?: Record<string, boolean>;
  taxRate?: number | null;
  taxInclusive?: boolean;
  price: number;
  deliveryPrice?: number; // سعر تطبيقات التوصيل (هنقرستيشن، جاهز، تويو...)
  cost: number;
  imageUrl?: string;
  image?: string | null;
  barcode?: string;
  isActive: boolean;
  trackInventory: boolean;
  quantity?: number; // Current stock count if tracking inventory
}

export type TableStatus = 'free' | 'occupied' | 'reserved' | 'merged';
export type CartLine = import("../utils/catalogPricing").Selection & { product: Product; quantity: number; notes?: string; approvalId?: string };

export interface RestaurantTable {
  id: string;
  label: string;
  seats: number;
  status: TableStatus;
  posX: number;
  posY: number;
  mergedWithTableId?: string | null;
}

export type ShiftStatus = 'open' | 'closed';

export interface Shift {
  businessDate?: string;
  zReport?: unknown;
  id: string;
  shiftNumber: number;
  cashierId: string;
  cashierName: string;
  openingCash: number;
  closingCash?: number;
  expectedCash?: number;
  cashDifference?: number;
  notes?: string;
  openedAt: string;
  closedAt?: string;
  status: ShiftStatus;
}

export type OrderType = 'dine_in' | 'takeaway' | 'delivery';
export type OrderStatus = 'open' | 'sent_to_kitchen' | 'completed' | 'cancelled';

export interface OrderItem {
  variantId?: string;
  modifierIds?: string[];
  approvalId?: string;
  id: string;
  productId: string;
  productNameSnapshot: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  notes?: string;
  status?: 'pending' | 'preparing' | 'ready' | 'delivered';
}

export interface Order {
  receiptPrintRequested?: boolean;
  channelId?: string;
  heldOrderId?: string | null;
  id: string; // client_uuid generated offline or online
  orderNumber: number;
  shiftId: string;
  cashierId: string;
  waiterId?: string | null;
  tableId?: string | null;
  customerId?: string | null;
  orderType: OrderType;
  status: OrderStatus;
  subtotal: number;
  discountAmount: number;
  discountReason?: string;
  taxAmount: number;
  total: number;
  notes?: string;
  createdAt: string;
  completedAt?: string;
  items: OrderItem[];
  payments: Payment[];
  syncedAt?: string;
  ignoreShiftValidation?: boolean;
}

export interface Payment {
  id: string;
  orderId: string;
  method: 'cash' | 'card' | 'split' | 'credit' | 'other';
  amount: number;
  tendered: number;
  changeDue: number;
  createdAt: string;
}

export interface Customer {
  id: string;
  fullName: string;
  phone: string;
  notes?: string;
  createdAt: string;
}

export interface HeldOrder {
  id: string;
  cashierId: string;
  cartSnapshot: {
    channelId?: string;
    items: {
      product: Product;
      quantity: number;
      notes?: string;
    }[];
    orderType: OrderType;
    tableId?: string | null;
    waiterId?: string | null;
    customerId?: string | null;
    notes?: string;
  };
  tableId?: string | null;
  customerId?: string | null;
  createdAt: string;
}

export interface InventoryItem {
  id: string;
  nameAr: string;
  unit: string;
  quantity: number;
  lowStockThreshold: number;
}

export interface InventoryTransaction {
  id: string;
  inventoryItemId: string;
  changeQty: number;
  reason: string;
  orderId?: string | null;
  createdBy: string;
  createdAt: string;
}

/** قناة بيع: المحل، هنقرستيشن، جاهز، تويو، إلخ */
export interface SalesChannel {
  id: string;
  name: string;
  orderType?: "dine_in" | "takeaway" | "delivery";
  fallback?: "none" | "base" | "markup" | "legacy";
  defaultMarkupPercent: number;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

/** سعر صنف مخصص لقناة معينة */
export interface ChannelItemPrice {
  itemId: string;
  channelId: string;
  price: number;
  updatedBy: string;
  updatedAt: string;
}

/** سجل تدقيق لأي تعديل سعر يدوي وقت البيع */
export interface PriceAuditLogEntry {
  id: string;
  itemId: string;
  itemName: string;
  orderId?: string;
  channelId: string | null;
  originalPrice: number;
  newPrice: number;
  deltaPercent: number;
  reason: string | null;
  performedByUserId: string;
  performedByUsername: string;
  approvedByUserId: string;
  timestamp: string;
}
