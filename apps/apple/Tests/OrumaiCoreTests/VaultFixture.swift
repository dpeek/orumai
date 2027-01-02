import Foundation

// Projected from a disposable Web Crypto vault using createVaultSetup,
// encryptNewItem and encryptVaultText in packages/core/src/vault-crypto.ts.
enum VaultFixture {
    static let password = "a café 🍃 with 雪"
    static let name = "Un café ☕️"
    static let names = [name, "SSH fixture"]
    static let data = Data(
        #"""
        {
            "kdfSalt": "fixture@orumai.test",
            "kdfIterations": 600000,
            "wrappedKey": "2.cRKEZGmfKo7nIEOISM24SA==|QZUfBG2Uu0xOScg4LOmRprZSEjWbpL2vZqKPJIpRsA8WBgF2UUzjK5UM84dvhTn6NT9Vd2XVujkxZC0EJYp/Q2ac1/RQpzQF71v1tBAk2b0=|KXHCH7YIQ/M98+U4UvnBWm74xEJDJArp9ouxGvjNzUE=",
            "keyId": "0c85bff7efd24dc194d1b942077329da",
            "items": [
                {
                    "id": "6d2d4e5c-fe2b-4b02-b33b-952b37ab95d5",
                    "type": 1,
                    "archivedAt": null,
                    "requiresMasterPassword": false,
                    "wrappedKey": "2.fFU2oO22wHzikHtDacH8VQ==|P9L8p+ZF4Kzr6qHLvF4Q9qTwIUgepGEdHFH0SbxFkov7tvlCoyCSEKeTdyL2xBEOwqE/dCURwQ60gdpSiRjZmkDOE71TUt7NgGEoGdoIUjY=|b/pXCkbceGHEKeWXrMaKY5gkvR/DKi2kI2CJdRwytpA=",
                    "name": "2.wSUF8JZSlsPKN54uGLVOdg==|c7YRm2X0KFVsNiurteGh4Q==|o6gysMrjpLf0dRrn5DTCPKPe/sPD7oxooMygdtvmmlg="
                },
                {
                    "id": "19af10bd-98a3-4e84-b40c-3ecc47e39fa7",
                    "type": 5,
                    "archivedAt": 1722720000000,
                    "requiresMasterPassword": true,
                    "wrappedKey": "2.5J0TJAuXwv1jqvzLo8Hk9g==|ldQYZ5jlWRDpNaAtLAhEBm6TurLkq/g7UpnOuuwSGQ8/KYUje/JC1z6XfVaIO4YSVBWM2nA9fX2P4K8m82zQGsHEBwkXS5a702+8VubGvTw=|tSYDwYYH2+0SzWJ+9LcOrNDa2/sEHAAoq8uxO1Ea34k=",
                    "name": "2.AOQAGWPmgLD2weQKY2P2CA==|0lZXdVYFIOy5HMEbKmHGFQ==|RgiOks8DKk7Gx8EuOIboPRkX7an+0t0CAVHO3i6g7Uc="
                }
            ],
            "trash": [],
            "folders": []
        }
        """#.utf8)
}
