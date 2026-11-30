class ResponseHandler {
  constructor(req, res) {
    this.req = req;
    this.res = res;
  }

  sender(code, message, data) {
    return this.res.status(code).json({ status: code, message, data });
  }

  response(code, message, data) {
    switch (code) {
      case STATUS_CODES.SUCCESS:
        return this.sender(code, message || "Request has been completed successfully.", data);

      case STATUS_CODES.CREATED:
        return this.sender(code, message || "Request has been created successfully.", data);

      case STATUS_CODES.ACCEPTED:
        return this.sender(code, message || "Request has been accepted for processing.", data);

      case STATUS_CODES.BAD_REQUEST:
        return this.sender(code, message || "Request line contained invalid characters.", data);

      case STATUS_CODES.UNAUTHORIZED:
        return this.sender(code, message || "You are not authorized to access.", data);

      case STATUS_CODES.FORBIDDEN:
        return this.sender(code, message || "You are not authorized to access.", data);

      case STATUS_CODES.NOT_FOUND:
        return this.sender(code, message || "Resource associated with the request could not be found.", data);

      case STATUS_CODES.CONFLICT:
        return this.sender(code, message || "Provided information already exist!", data);

      case STATUS_CODES.VALIDATION_ERROR:
        return this.sender(code, message || "Validation error !", data);

      case STATUS_CODES.SERVER_ERROR:
        return this.sender(code, message || "Request failed due to an internal error.", data);

      default:
        return this.sender(code, message, data);
    }
  }
}

module.exports = ResponseHandler;
