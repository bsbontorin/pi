#ifndef PI_CLIPBOARD_H
#define PI_CLIPBOARD_H

#include "napi.h"
#include <stdlib.h>

typedef enum { CLIPBOARD_TEXT, CLIPBOARD_IMAGE } clipboard_operation;
typedef enum {
    CLIPBOARD_UNAVAILABLE,
    CLIPBOARD_EMPTY,
    CLIPBOARD_UTF8,
    CLIPBOARD_LATIN1,
    CLIPBOARD_BUFFER
} clipboard_format;

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    clipboard_operation operation;
    clipboard_format format;
    void* data;
    size_t length;
    const char* error;
} clipboard_job;

// Only this function runs on the worker thread. It must not call N-API.
static void clipboard_execute(clipboard_job* job);

static void* clipboard_alloc(size_t size) {
    return calloc(1, size);
}

static void clipboard_free(void* data) {
    free(data);
}

static void PI_NAPI_CALL execute_clipboard_work(napi_env env, void* data) {
    (void)env;
    clipboard_execute(data);
}

static void PI_NAPI_CALL complete_clipboard_work(napi_env env, int status, void* data) {
    clipboard_job* job = data;
    napi_create_string_utf8_fn create_string = (napi_create_string_utf8_fn)node_symbol("napi_create_string_utf8");
    napi_value result = undefined_value(env);
    if (status != 0) job->error = "Clipboard operation cancelled";
    if (!job->error) {
        if (job->format == CLIPBOARD_EMPTY) {
            result = null_value(env);
        } else if (job->format == CLIPBOARD_BUFFER) {
            napi_create_buffer_copy_fn create_buffer = (napi_create_buffer_copy_fn)node_symbol("napi_create_buffer_copy");
            status = create_buffer(env, job->length, job->data, 0, &result);
        } else if (job->format == CLIPBOARD_UTF8 || job->format == CLIPBOARD_LATIN1) {
            napi_create_string_utf8_fn create_text = job->format == CLIPBOARD_LATIN1
                ? (napi_create_string_utf8_fn)node_symbol("napi_create_string_latin1") : create_string;
            status = create_text(env, job->data, job->length, &result);
        }
        if (status != 0) job->error = "Could not create clipboard value";
    }
    if (job->error) {
        napi_create_error_fn create_error = (napi_create_error_fn)node_symbol("napi_create_error");
        napi_value message;
        create_string(env, job->error, NAPI_AUTO_LENGTH, &message);
        create_error(env, 0, message, &result);
    }
    napi_settle_deferred_fn settle = (napi_settle_deferred_fn)node_symbol(
        job->error ? "napi_reject_deferred" : "napi_resolve_deferred"
    );
    settle(env, job->deferred, result);
    napi_async_work_fn delete_work = (napi_async_work_fn)node_symbol("napi_delete_async_work");
    delete_work(env, job->work);
    clipboard_free(job->data);
    clipboard_free(job);
}

static napi_value queue_clipboard(napi_env env, napi_callback_info info, clipboard_operation operation) {
    napi_create_async_work_fn create_work = (napi_create_async_work_fn)node_symbol("napi_create_async_work");
    napi_async_work_fn queue_work = (napi_async_work_fn)node_symbol("napi_queue_async_work");
    napi_async_work_fn delete_work = (napi_async_work_fn)node_symbol("napi_delete_async_work");
    napi_create_promise_fn create_promise = (napi_create_promise_fn)node_symbol("napi_create_promise");
    napi_create_string_utf8_fn create_string = (napi_create_string_utf8_fn)node_symbol("napi_create_string_utf8");
    if (!create_work || !queue_work || !delete_work || !create_promise || !create_string) {
        return fail(env, "Async clipboard API unavailable");
    }
    clipboard_job* job = clipboard_alloc(sizeof(*job));
    if (!job) return fail(env, "Out of memory");
    job->operation = operation;
    (void)info;
    napi_value name = 0;
    napi_value promise = 0;
    if (create_string(env, "pi.clipboard", NAPI_AUTO_LENGTH, &name) != 0 ||
        create_work(env, 0, name, execute_clipboard_work, complete_clipboard_work, job, &job->work) != 0 ||
        create_promise(env, &job->deferred, &promise) != 0 || queue_work(env, job->work) != 0) {
        if (job->work) delete_work(env, job->work);
        clipboard_free(job->data);
        clipboard_free(job);
        return fail(env, "Could not queue clipboard operation");
    }
    return promise;
}

static napi_value PI_NAPI_CALL get_clipboard_text(napi_env env, napi_callback_info info) {
    return queue_clipboard(env, info, CLIPBOARD_TEXT);
}

static napi_value PI_NAPI_CALL get_clipboard_image(napi_env env, napi_callback_info info) {
    return queue_clipboard(env, info, CLIPBOARD_IMAGE);
}


#endif
