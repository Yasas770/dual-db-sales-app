// One sales transaction, described once and used by both databases, the CSV
// loader, validation and the front end's editor.
//   name   field name in the API and in records
//   csv    column in Sales_transactions_2022_2025.csv
//   sql    column in the SQLite `transactions` table
//   path   location in the MongoDB document (nested sub-documents)
//   type   text | int | real | date | time
export const KEY_FIELD = { name: 'transactionId', csv: 'Transaction_ID', label: 'Transaction ID' }

const f = (name, csv, path, type, label, extra = {}) => ({
  name,
  csv,
  sql: csv.toLowerCase(),
  path,
  type,
  label,
  group: path.includes('.') ? path.split('.')[0] : 'other',
  ...extra,
})

export const FIELDS = [
  f('orderId', 'Order_ID', 'order.orderId', 'text', 'Order ID', { required: true, search: true }),
  f('orderDate', 'Order_Date', 'order.date', 'date', 'Order date', { required: true }),
  f('orderTime', 'Order_Time', 'order.time', 'time', 'Order time'),
  f('orderYear', 'Order_Year', 'order.year', 'int', 'Order year', { facet: true }),
  f('salesChannel', 'Sales_Channel', 'order.channel', 'text', 'Sales channel', { facet: true }),
  f('orderStatus', 'Order_Status', 'order.status', 'text', 'Order status', { facet: true }),
  f('customerId', 'Customer_ID', 'customer.customerId', 'text', 'Customer ID', { required: true, search: true }),
  f('customerName', 'Customer_Name', 'customer.name', 'text', 'Customer name', { search: true }),
  f('customerAge', 'Customer_Age', 'customer.age', 'int', 'Customer age'),
  f('customerGender', 'Customer_Gender', 'customer.gender', 'text', 'Customer gender'),
  f('customerSegment', 'Customer_Segment', 'customer.segment', 'text', 'Customer segment', { facet: true }),
  f('storeId', 'Store_ID', 'store.storeId', 'text', 'Store ID', { search: true }),
  f('storeName', 'Store_Name', 'store.name', 'text', 'Store name', { search: true }),
  f('country', 'Country', 'store.country', 'text', 'Country', { facet: true, search: true }),
  f('region', 'Region', 'store.region', 'text', 'Region', { search: true }),
  f('city', 'City', 'store.city', 'text', 'City', { search: true }),
  f('productId', 'Product_ID', 'product.productId', 'text', 'Product ID', { required: true, search: true }),
  f('productName', 'Product_Name', 'product.name', 'text', 'Product name', { search: true }),
  f('productCategory', 'Product_Category', 'product.category', 'text', 'Product category', { facet: true, search: true }),
  f('productSubcategory', 'Product_Subcategory', 'product.subcategory', 'text', 'Product subcategory', { search: true }),
  f('inventoryLevel', 'Inventory_Level', 'product.inventoryLevel', 'int', 'Inventory level'),
  f('quantity', 'Quantity', 'pricing.quantity', 'int', 'Quantity', { required: true }),
  f('unitPrice', 'Unit_Price', 'pricing.unitPrice', 'real', 'Unit price', { required: true }),
  f('discountPercentage', 'Discount_Percentage', 'pricing.discountPercentage', 'real', 'Discount %'),
  f('salesAmount', 'Sales_Amount', 'pricing.salesAmount', 'real', 'Sales amount', { required: true }),
  f('costAmount', 'Cost_Amount', 'pricing.costAmount', 'real', 'Cost amount'),
  f('profit', 'Profit', 'pricing.profit', 'real', 'Profit'),
  f('promotionCode', 'Promotion_Code', 'pricing.promotionCode', 'text', 'Promotion code', { search: true }),
  f('paymentMethod', 'Payment_Method', 'fulfilment.paymentMethod', 'text', 'Payment method'),
  f('shippingMethod', 'Shipping_Method', 'fulfilment.shippingMethod', 'text', 'Shipping method'),
  f('deliveryDays', 'Delivery_Days', 'fulfilment.deliveryDays', 'int', 'Delivery days'),
  f('returnFlag', 'Return_Flag', 'fulfilment.returnFlag', 'text', 'Returned', { options: ['Yes', 'No'] }),
  f('returnReason', 'Return_Reason', 'fulfilment.returnReason', 'text', 'Return reason'),
  f('salesRepresentative', 'Sales_Representative', 'salesRepresentative', 'text', 'Sales representative', { search: true }),
  f('customerRating', 'Customer_Rating', 'customerRating', 'int', 'Customer rating (1–5)'),
]

export const FIELD_NAMES = FIELDS.map((x) => x.name)
export const SEARCH_FIELDS = FIELDS.filter((x) => x.search)
export const FACET_FIELDS = FIELDS.filter((x) => x.facet)
export const fieldByName = Object.fromEntries(FIELDS.map((x) => [x.name, x]))

export const isNumeric = (field) => field.type === 'int' || field.type === 'real'
