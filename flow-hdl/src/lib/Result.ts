import type {IResult} from "../interfaces/IResult.ts";

export default class Result implements IResult {
    isSuccess: boolean
    message: string

    constructor() {
        this.isSuccess = true;
        this.message = "";
    }

    fail(failureMessage: string) {
        this.isSuccess = false;
        this.message = failureMessage;
    }

    combine(result: Result) {
        this.isSuccess = this.isSuccess && result.isSuccess;

        if (!result.isSuccess) {
            this.message = `${this.message}\n${result.message}`;
        }
    }
}
