import { resolve4, resolve6 } from "node:dns/promises";
import ipaddr from "ipaddr.js";

export const isPublicAddress = (value: string) => {
  if (!ipaddr.isValid(value)) return false;
  const address = ipaddr.parse(value);
  return (
    address.range() === "unicast" &&
    (address.kind() === "ipv4" || (address.toByteArray()[0]! & 0xe0) === 0x20)
  );
};

const addressRecords = (error: NodeJS.ErrnoException): string[] => {
  if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
  throw error;
};

export const resolvesPublicly = async (host: string) => {
  const records = await Promise.all([
    resolve4(host).catch(addressRecords),
    resolve6(host).catch(addressRecords),
  ]);
  const addresses = records.flat();
  return addresses.length > 0 && addresses.every(isPublicAddress);
};
