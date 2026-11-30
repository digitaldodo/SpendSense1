package com.digitaldodo.arth.core.security

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import java.util.concurrent.ConcurrentHashMap

object SessionExpiryBus {
    private val _events = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val events = _events.asSharedFlow()

    fun notifyExpired(reason: String = "Your session has expired. Please sign in again.") {
        _events.tryEmit(reason)
    }
}

class SecureStorage(context: Context) {
    private val prefs: SharedPreferences? = createEncryptedPrefs(context.applicationContext)

    private fun buildEncryptedPrefs(context: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()

        return EncryptedSharedPreferences.create(
            context,
            PREFS_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    private fun createEncryptedPrefs(context: Context): SharedPreferences? {
        return try {
            buildEncryptedPrefs(context)
        } catch (e: Exception) {
            Log.e("SecureStorage", "EncryptedSharedPreferences initialization failed; resetting encrypted store", e)
            runCatching { context.deleteSharedPreferences(PREFS_NAME) }
            try {
                buildEncryptedPrefs(context)
            } catch (retryEx: Exception) {
                // Never fall back to plaintext SharedPreferences for access/refresh tokens.
                Log.e("SecureStorage", "EncryptedSharedPreferences unavailable; using volatile in-memory session only", retryEx)
                null
            }
        }
    }

    fun saveSession(accessToken: String, refreshToken: String, userId: String, email: String) {
        if (prefs != null) {
            prefs.edit()
                .putString(KEY_ACCESS_TOKEN, accessToken)
                .putString(KEY_REFRESH_TOKEN, refreshToken)
                .putString(KEY_USER_ID, userId)
                .putString(KEY_USER_EMAIL, email)
                .apply()
        } else {
            volatileSession[KEY_ACCESS_TOKEN] = accessToken
            volatileSession[KEY_REFRESH_TOKEN] = refreshToken
            volatileSession[KEY_USER_ID] = userId
            volatileSession[KEY_USER_EMAIL] = email
        }
    }

    fun getAccessToken(): String? = prefs?.getString(KEY_ACCESS_TOKEN, null) ?: volatileSession[KEY_ACCESS_TOKEN]
    fun getRefreshToken(): String? = prefs?.getString(KEY_REFRESH_TOKEN, null) ?: volatileSession[KEY_REFRESH_TOKEN]
    fun getUserId(): String? = prefs?.getString(KEY_USER_ID, null) ?: volatileSession[KEY_USER_ID]
    fun getUserEmail(): String? = prefs?.getString(KEY_USER_EMAIL, null) ?: volatileSession[KEY_USER_EMAIL]

    fun isLoggedIn(): Boolean = !getAccessToken().isNullOrBlank()

    fun setBiometricLockEnabled(enabled: Boolean) {
        prefs?.edit()?.putBoolean(KEY_BIOMETRIC_LOCK, enabled)?.apply()
    }

    fun isBiometricLockEnabled(): Boolean = prefs?.getBoolean(KEY_BIOMETRIC_LOCK, false) ?: false

    fun getLastSyncTimestamp(): Long {
        val uid = getUserId().orEmpty()
        val key = if (uid.isNotBlank()) "${KEY_LAST_SYNC}_$uid" else KEY_LAST_SYNC
        return prefs?.getLong(key, 0L) ?: 0L
    }

    fun setLastSyncTimestamp(timestamp: Long) {
        val uid = getUserId().orEmpty()
        val key = if (uid.isNotBlank()) "${KEY_LAST_SYNC}_$uid" else KEY_LAST_SYNC
        prefs?.edit()?.putLong(key, timestamp)?.apply()
    }

    fun clearSession() {
        volatileSession.remove(KEY_ACCESS_TOKEN)
        volatileSession.remove(KEY_REFRESH_TOKEN)
        volatileSession.remove(KEY_USER_ID)
        volatileSession.remove(KEY_USER_EMAIL)
        prefs?.edit()
            ?.remove(KEY_ACCESS_TOKEN)
            ?.remove(KEY_REFRESH_TOKEN)
            ?.remove(KEY_USER_ID)
            ?.remove(KEY_USER_EMAIL)
            ?.apply()
    }

    companion object {
        private const val PREFS_NAME = "arth_secure_prefs"
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_USER_ID = "user_id"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_BIOMETRIC_LOCK = "biometric_lock_enabled"
        private const val KEY_LAST_SYNC = "last_sync_timestamp"
        private val volatileSession = ConcurrentHashMap<String, String>()
    }
}
